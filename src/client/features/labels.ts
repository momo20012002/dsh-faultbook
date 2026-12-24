/**
 * The one place a field's name is written.
 *
 * The same column used to be labelled "API 级别" in the form, "API" in the detail table and "API" again in the
 * quick edit, and "证据" in the form but "凭据" in the detail table. Two names for one value read as two
 * different things, so every label now comes from here: renaming a field is a one-line change, and the three
 * surfaces cannot drift apart again.
 */
export const FIELD = {
  // Every label line is a label and the first one is simply the most important, so the first label is not
  // a "classification". Its capsule says what it is in the tooltip rather than carrying a second name.
  domain: '这条记录最重要的标签（第一行）',
  tags: '标签',
  error: '原始错误',
  cause: '故障原因',
  solution: '解决方案',
  evidence: '依据',
  source: '来源',
  updated: '更新时间',
} as const
