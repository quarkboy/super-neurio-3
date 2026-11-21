// Coordinates and the base64 JPEG must come from the same native snapshot.
export function annotatedFrame(image, edges) {
  const markers = edges
    ? [
        [edges.left, edges.leftY, -1, "#ffe34c"],
        [edges.right, edges.rightY, 1, "#37f4e0"],
      ]
        .map(([x, y, dir, color]) => {
          const path = `M ${x} ${y - 12} V ${y} h ${dir * 9}`;
          return `<path d="${path}" stroke="#111" stroke-width="3"/><path d="${path}" stroke="${color}"/>`;
        })
        .join("")
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 240" preserveAspectRatio="none" fill="none"><image width="256" height="240" href="data:image/jpeg;base64,${image}"/>${markers}</svg>`;
}
