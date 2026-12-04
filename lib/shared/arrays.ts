export function repeat<T>(value: T, count: number): T[] {
  return Array<T>(count).fill(value);
}
