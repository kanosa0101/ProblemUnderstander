"""Host-only byte forwarding for the SDK's published DNA gRPC service."""

from concurrent.futures import ThreadPoolExecutor
import hmac
import json
import os
from pathlib import Path
import sys
from urllib.request import getproxies

import grpc
from alphagenome.protos.v1 import dna_model_service_pb2


CHANNEL_OPTIONS = [
    ("grpc.max_send_message_length", -1),
    ("grpc.max_receive_message_length", -1),
]
TOKEN_HEADER = "x-bioproblem-gateway-token"


def create_server(channel, api_key, proxy_token):
    """Forward only RPCs defined by the installed official protobuf descriptor."""
    service = dna_model_service_pb2.DESCRIPTOR.services_by_name["DnaModelService"]
    handlers = {}
    for method in service.methods:
        rpc_path = f"/{service.full_name}/{method.name}"
        kind = ("stream" if method.client_streaming else "unary") + "_" + (
            "stream" if method.server_streaming else "unary"
        )
        upstream = getattr(channel, kind)(rpc_path)

        def forward(request, context, upstream=upstream):
            supplied = dict(context.invocation_metadata()).get(TOKEN_HEADER, "")
            if not hmac.compare_digest(supplied, proxy_token):
                context.abort(grpc.StatusCode.UNAUTHENTICATED, "Invalid gateway token.")
            # Client metadata is deliberately not forwarded to the provider.
            call = upstream(
                request,
                metadata=[("x-goog-api-key", api_key)],
            )
            # No-deadline contexts report an enormous sentinel; converting it
            # to an upstream timeout can overflow. Cancellation propagates both
            # caller deadlines and explicit cancellation without a new timeout.
            context.add_callback(call.cancel)
            try:
                yield from call
            except grpc.RpcError as error:
                # Upstream details may contain credentials or private inputs.
                context.abort(error.code(), "Prediction provider RPC failed.")

        # The official service currently has six bidirectional streaming RPCs
        # and one unary-request/server-streaming metadata RPC.
        if not method.server_streaming:
            raise RuntimeError("Unsupported nonstreaming provider response.")
        handlers[method.name] = getattr(grpc, f"{kind}_rpc_method_handler")(forward)

    server = grpc.server(ThreadPoolExecutor(max_workers=8), options=CHANNEL_OPTIONS)
    server.add_generic_rpc_handlers((grpc.method_handlers_generic_handler(service.full_name, handlers),))
    return server


def main():
    # Configuration uses stdin, so even the temporary token is absent from argv.
    config = json.loads(sys.stdin.readline())
    api_key = os.environ.get("ALPHAGENOME_API_KEY")
    if not api_key:
        key_path = Path(os.environ.get(
            "BIOPROBLEM_ALPHAGENOME_KEY_FILE",
            str(Path.home() / ".pi" / "agent" / "alphagenome-api-key"),
        ))
        api_key = key_path.read_text(encoding="utf-8").strip()
    if not api_key or not isinstance(config.get("proxyToken"), str) or not config["proxyToken"]:
        raise ValueError("Missing gateway credential.")
    # gRPC does not read the Windows proxy registry itself.
    os.environ.setdefault("https_proxy", getproxies().get("https", ""))
    channel = grpc.secure_channel(
        "dns:///gdmscience.googleapis.com:443",
        grpc.ssl_channel_credentials(),
        options=CHANNEL_OPTIONS,
    )
    server = create_server(channel, api_key, config["proxyToken"])
    port = server.add_insecure_port("0.0.0.0:0")
    if not port:
        raise RuntimeError("Gateway could not bind a temporary port.")
    server.start()
    print(json.dumps({"port": port}), flush=True)
    try:
        # Closing the owning Node process's pipe ends this per-run gateway.
        sys.stdin.read()
    finally:
        server.stop(0).wait()
        channel.close()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("Prediction gateway failed; check host grpc/protobuf installation and private credential.", file=sys.stderr)
        sys.exit(1)
