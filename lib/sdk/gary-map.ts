// Gary's turn on the world map. Four actions are registered when Mario
// arrives on the map and stay as they are until he enters a stage:
//   mario_list_items   what Mario is carrying, numbered
//   mario_use_item     use the item with that number
//   mario_list_places  the places Mario can walk to and enter from where he stands, numbered
//   mario_go_to        walk to the place with that number and enter it; this ends the turn
// A number with no entry fails with the current list. Each action is answered
// as soon as it is known to be valid, before the game acts on it; what then
// happened is in the state of the next force.
import { describeItems } from "../campaign/map.ts";
import type { MapTurn } from "../campaign/play.ts";
import type { Action, GaryLink } from "./gary-link.ts";

const number = (key: string) => ({ type: "object", properties: { [key]: { type: "integer", minimum: 1 } }, required: [key] });
export const mapActions: Action[] = [
  { name: "mario_list_items", description: "List the items Mario is carrying, numbered, and what each does." },
  { name: "mario_use_item", description: "Use one of Mario's items now, on the world map. `item` is its number in the mario_list_items list.",
    schema: number("item") },
  { name: "mario_list_places", description: "List the places Mario can walk to and enter from where he stands, numbered." },
  { name: "mario_go_to", description: "Walk to a place and enter it. `place` is its number in the mario_list_places list.",
    schema: number("place") },
];
/** One entry for each kind of item Mario carries, in inventory order; its place in the list is its number. */
export function itemKinds(view: MapTurn["view"]) {
  return view.items.filter((item, i) => view.items.findIndex((other) => other.id === item.id) === i);
}
export const itemList = (view: MapTurn["view"]) =>
  view.items.length ? "Mario is carrying:\n" + describeItems(view.items).map((line, i) => `${i + 1}. ${line}`).join("\n")
    : "Mario is carrying no items.";
export const placeList = (view: MapTurn["view"]) =>
  view.options.length ? "Mario can go to:\n" + view.options.map((place, i) => `${i + 1}. ${place.text}`).join("\n")
    : "There is nowhere Mario can walk to and enter from here.";
const pick = <T>(list: T[], number: unknown) => (Number.isInteger(number) ? list[(number as number) - 1] : undefined);

/** Runs the map turn and returns the id of the place chosen. The link must already have mapActions set. */
export async function chooseMapWithGary(link: GaryLink, turn: MapTurn, {
  priority = "low" as "low" | "medium" | "high",
  onEvent = (_text: string) => {},
} = {}) {
  let last = "";
  link.refuseQueued("Mario has only just arrived on the map.");
  // News from the game, open for her to speak about.
  for (const notice of turn.notices) await link.context(notice, false);
  for (;;) {
    await link.force({
      query: "Mario is on the world map. Look at your items or the places you can reach, use an item if you like, then go somewhere.",
      state: [turn.view.scene, last].filter(Boolean).join("\n"),
      priority,
    });
    last = "";
    // A failed action is retried under the same force; anything else gets a new one.
    for (let retry = true; retry; ) {
      retry = false;
      const { id, name, args } = await link.next();
      const view = turn.view;
      if (name === "mario_list_items" || name === "mario_list_places") {
        onEvent(name === "mario_list_items" ? "Gary looks at the items" : "Gary looks at where Mario can go");
        link.result(id, true, name === "mario_list_items" ? itemList(view) : placeList(view));
      } else if (name === "mario_use_item") {
        const item = pick(itemKinds(view), args.item);
        if (!item) {
          link.result(id, false, "No item has that number. " + itemList(view));
          retry = true;
          continue;
        }
        link.result(id, true, "Mario takes out the " + item.name + ".");
        const used = await turn.useItem(item);
        // Using an item renumbers the rest, so the next state carries the new list.
        last = used.message + " " + itemList(turn.view);
      } else if (name === "mario_go_to") {
        const place = pick(view.options, args.place);
        if (!place) {
          link.result(id, false, "No place has that number. " + placeList(view));
          retry = true;
          continue;
        }
        link.result(id, true, "Mario sets off for " + place.name + ".");
        return place.id;
      } else {
        link.result(id, false, `There is no action called ${name} on the world map.`);
        retry = true;
      }
    }
  }
}
