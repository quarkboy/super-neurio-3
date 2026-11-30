// Coordinates are NES pixels. Use a rim arrow when the target is off camera.
function drawCourseGoalArrow(svg, frame) {
  const marker = frame?.marker;
  if (!marker) { svg.replaceChildren(); return; }
  const x = marker.x - frame.camX, y = marker.y - frame.camY;
  const off = x < 0 || x >= 256 || y < 0 || y >= 240;
  let dx = x - 128, dy = y - 120;
  const scale = off ? Math.min(124 / Math.abs(dx), 116 / Math.abs(dy)) : 1;
  const tipX = 128 + dx * scale, tipY = 120 + dy * scale;
  if (!off) { dx = x < 128 ? -1 : 1; dy = y < 120 ? -1 : 1; }
  const length = Math.hypot(dx, dy);
  dx /= length; dy /= length;
  const shaftX = tipX - 19*dx, shaftY = tipY - 19*dy;
  const path = "M " + shaftX + " " + shaftY + " L " + tipX + " " + tipY +
    " m " + (-7*dx+4*dy) + " " + (-7*dy-4*dx) + " L " + tipX + " " + tipY +
    " l " + (-7*dx-4*dy) + " " + (-7*dy+4*dx);
  const ns = "http://www.w3.org/2000/svg";
  if (!svg.firstElementChild) {
    for (const [color, width] of [["#192025",4],["#50fff2",1.8]]) {
      const line = document.createElementNS(ns,"path");
      line.setAttribute("fill","none"); line.setAttribute("stroke",color);
      line.setAttribute("stroke-width",width); line.setAttribute("stroke-linecap","round");
      line.setAttribute("stroke-linejoin","round"); svg.append(line);
    }
    const label = document.createElementNS(ns,"text");
    for (const [key,value] of Object.entries({"font-size":"8","font-family":"system-ui",
      fill:"white",stroke:"#111","stroke-width":"2.3","paint-order":"stroke"}))
      label.setAttribute(key,value);
    svg.append(label);
  }
  const [outline,arrow,label] = svg.children;
  outline.setAttribute("d",path); arrow.setAttribute("d",path);
  arrow.setAttribute("stroke",marker.remembered ? "#ffce79" : "#50fff2");
  label.setAttribute("x",Math.max(5,Math.min(251,shaftX)));
  label.setAttribute("y",Math.max(10,Math.min(236,shaftY-2)));
  label.setAttribute("text-anchor",shaftX < 128 ? "start" : "end");
  label.textContent = [marker.label,marker.remembered && "last seen",off && "offscreen"].filter(Boolean).join(" · ");
}
