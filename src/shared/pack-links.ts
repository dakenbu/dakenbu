export function packLinks(roomUrl: string, packId: string) {
  const query = packId ? `?packId=${encodeURIComponent(packId)}` : "";
  return { play: roomUrl + query, ranking: roomUrl + "/ranking" + query };
}

export function initialPackId(packs: readonly { id: string }[], search: string) {
  const requested = new URLSearchParams(search).get("packId");
  return packs.find(pack => pack.id === requested)?.id ?? packs[0]?.id ?? "";
}
