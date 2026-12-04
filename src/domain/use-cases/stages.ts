export const stages = [
  'Collect',
  'Observe',
  'Correlate',
  'Attribute',
  'Decide',
  'Remediate',
  'Verify',
  'Learn',
] as const;
export type StageName = (typeof stages)[number];
export type StageResult<Output> =
  { status: 'continue'; output: Output } | { status: 'stop'; reason: string };
export interface Stage<Input, Output> {
  name: StageName;
  run(input: Input): Promise<StageResult<Output>>;
}
