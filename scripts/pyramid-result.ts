// The practice entrance is Mario's World 2 pyramid panel on map screen 1,
// at (64,128) within that screen. Map_Completions stores a byte per column
// across all screens. At y=$80 the row mask is $02 (PRG026).
export function pyramidPanelCleared(packet) {
  return Boolean(Buffer.from(packet.cart, "base64")[0x1d14] & 0x02);
}

export function pyramidResult(packet, raw, entrance, awardedCard) {
  const ram = Buffer.from(packet.ram, "base64");
  return raw.world === 2 && raw.tileset === 0 && raw.renderer === 0xc0 &&
    raw.mapOperation === 13 && raw.mapTravel === 0 &&
    ram[0x77] === 1 && raw.mapX === 64 && raw.mapY === 128 &&
    raw.lives >= entrance.lives && !entrance.panelCleared && pyramidPanelCleared(packet) &&
    entrance.firstCard === 0 && [1, 2, 3].includes(awardedCard) &&
    raw.firstCard === awardedCard;
}
