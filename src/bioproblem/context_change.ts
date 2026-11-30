/** A narrow reminder for explicit changes; this never derives scientific facts. */
export function isExplicitContextChange(text: string): boolean {
  return /(?:将|把|现在|现将|现在将)?\s*(?:刺激(?:条件)?|研究对象|细胞(?:模型|类型)?|实验背景|背景|组织|物种|处理条件|分析条件)[^。\n]{0,32}(?:改为|改成|换为|换成|切换到)/u.test(text)
    || /(?:现在|接下来|本轮)[^。\n]{0,20}(?:改用|换成|切换到)/u.test(text)
    || /\b(?:switch|change|replace)\s+(?:the\s+)?(?:stimulus|stimulation|cell\s+model|model|context|condition|species|tissue|treatment)\b[^.\n]{0,60}\b(?:to|with)\b/iu.test(text);
}
