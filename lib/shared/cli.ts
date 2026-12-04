export type Args = readonly string[];

export function flag(name: string, args: Args = process.argv.slice(2)): boolean {
  return args.includes(`--${name}`);
}

export function option(name: string, args: Args = process.argv.slice(2)): string | undefined {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

export function numberOption(
  name: string,
  fallback: number,
  min: number,
  max: number,
  args: Args = process.argv.slice(2),
): number {
  const value = Number(option(name, args) ?? fallback);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw Error(`Invalid --${name}`);
  }
  return value;
}
