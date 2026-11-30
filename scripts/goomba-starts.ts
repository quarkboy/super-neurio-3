// Keep the evaluation starts separate from motor development. Every transformation
// is ordinary input on the entrance fixture, before either order is issued.
export const development = { id: "development", inputs: [] };
const approaches = {
  standing: [],
  walking: [[128, 14]],
  running: [[130, 26]],
  leftward: [
    [128, 13],
    [64, 17],
  ],
};
export const heldOut = [3, 8, 13, 18, 23].flatMap((wait) =>
  Object.entries(approaches).map(([name, steps]) => ({
    id: name + "-" + wait,
    inputs: [[0, wait], ...steps],
  })),
);
