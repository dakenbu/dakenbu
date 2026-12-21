function getMemberStorageKey(slug: string) {
  return `dakenbu_member_${slug}`;
}

export interface StoredMember {
  anonymousToken: string;
  nickname: string;
}

export function readStoredMember(slug: string): StoredMember | undefined {
  try {
    const raw = window.localStorage.getItem(getMemberStorageKey(slug));
    const saved = raw && JSON.parse(raw);
    if (typeof saved?.anonymousToken === "string" && typeof saved?.nickname === "string") {
      return { anonymousToken: saved.anonymousToken, nickname: saved.nickname };
    }
  } catch { /* The room can still be used without persistent storage. */ }
}

export function storeMember(slug: string, member: StoredMember) {
  try {
    window.localStorage.setItem(getMemberStorageKey(slug), JSON.stringify(member));
  } catch { /* Keep the membership for this visit. */ }
}
