// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { captureInvitation, takeInvitation } from "./tournament-invite";

afterEach(() => {
  sessionStorage.clear();
  history.replaceState(null, "", "/");
  window.dispatchEvent(new Event("pagehide"));
});

it("consumes a tournament invitation only once, before a slow page module loads", () => {
  history.replaceState({ other: "value" }, "", "/tournaments/join/?source=private#new.room-proof");
  captureInvitation();
  expect(location.hash + location.search).toBe("");
  expect(history.state).toBe(null);
  expect(takeInvitation()).toBe("new.room-proof");
  expect(takeInvitation()).toBeNull();
  expect(localStorage.length + sessionStorage.length).toBe(0);
});

it.each(["pagehide", "popstate"])("never carries an unclaimed receipt through %s", event => {
  history.replaceState(null, "", "/tournaments/join#temporary");
  captureInvitation();
  window.dispatchEvent(new Event(event));
  expect(takeInvitation()).toBeNull();
});

it("rejects malformed fragments and leaves unrelated routes intact", () => {
  history.replaceState(null, "", "/tournaments/join#not%20valid");
  captureInvitation();
  expect(takeInvitation()).toBe("");
  expect(location.hash).toBe("");
  history.replaceState(null, "", "/guide/room#practice");
  captureInvitation();
  expect(location.hash).toBe("#practice");
});

const seat = "dakenbu_tournament_seat";

it.each(["#new.room", "#bad%20invite", "#"])("starts a fresh reception before the page module loads (%s)", hash => {
  sessionStorage.setItem(seat, "old player");
  sessionStorage.setItem(seat + ":event", "organizer");
  history.replaceState(null, "", "/tournaments/join" + hash);
  captureInvitation();
  expect(sessionStorage.getItem(seat)).toBeNull();
  expect(sessionStorage.getItem(seat + ":event")).toBe("organizer");
  expect(location.href).not.toContain("#");
  expect(takeInvitation()).toBe(hash === "#new.room" ? "new.room" : "");
  expect(takeInvitation()).toBeNull();
});

it("keeps a normal reload separate from a new fragment in the same document", () => {
  sessionStorage.setItem(seat, "current player");
  history.replaceState(null, "", "/tournaments/join/");
  captureInvitation();
  expect(takeInvitation()).toBeNull();
  expect(sessionStorage.getItem(seat)).toBe("current player");
  history.replaceState(null, "", "/tournaments/join/#new");
  expect(takeInvitation()).toBe("new");
  expect(sessionStorage.getItem(seat)).toBeNull();
  expect(location.hash).toBe("");
});
