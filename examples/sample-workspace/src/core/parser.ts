export function parse(input: string): string[] {
  return input.split('\n').filter(Boolean);
}
