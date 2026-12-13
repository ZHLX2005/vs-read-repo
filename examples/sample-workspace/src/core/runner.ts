import { parse } from './parser.ts';

export async function run(input: string): Promise<string[]> {
  const items = parse(input);
  return items;
}
