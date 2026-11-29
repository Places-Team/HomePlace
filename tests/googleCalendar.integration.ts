import assert from "node:assert/strict";
import test from "node:test";
import { prisma } from "../src/lib/db";
import { calendarEvents, linkAccount, linkedAccount } from "../src/lib/google";

test("a rejected Google refresh token requires reconnect, while a temporary failure can retry", async (t) => {
  t.after(() => prisma.$disconnect());
  const userId = "calendar-test";
  await prisma.googleAccount.create({
    data: {
      userId,
      email: "calendar@example.test",
      accessToken: "expired-access",
      refreshToken: "old-refresh",
      expiresAt: new Date(0),
      scope: "calendar",
    },
  });

  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "https://oauth2.googleapis.com/token");
    return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
  });
  const from = new Date(0);
  const to = new Date(86_400_000);
  assert.equal(await calendarEvents(userId, from, to), null);
  assert.equal((await linkedAccount(userId))?.reconnectRequiredAt, null);

  fetchMock.mock.mockImplementation(async () =>
    Response.json({ error: "invalid_grant" }, { status: 400 })
  );
  assert.equal(await calendarEvents(userId, from, to), null);
  assert.equal(await calendarEvents(userId, from, to), null);
  assert.equal(fetchMock.mock.callCount(), 2, "revoked refresh tokens must not be retried");
  const disconnected = await linkedAccount(userId);
  assert.equal(disconnected?.email, "calendar@example.test");
  assert.ok(disconnected?.reconnectRequiredAt);

  fetchMock.mock.mockImplementation(async (url: string) => {
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600, scope: "calendar" });
    }
    if (url === "https://www.googleapis.com/oauth2/v2/userinfo") {
      return Response.json({ email: "calendar@example.test" });
    }
    assert.ok(url.startsWith("https://www.googleapis.com/calendar/v3/"));
    return Response.json({ items: [] });
  });
  assert.equal((await linkAccount(userId, "new-code")).ok, true);
  assert.equal((await linkedAccount(userId))?.reconnectRequiredAt, null);
  assert.deepEqual(await calendarEvents(userId, from, to), []);
});
