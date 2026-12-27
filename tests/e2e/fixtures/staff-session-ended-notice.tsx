import { createRoot } from "react-dom/client";

import { StaffIdleLimit } from "../../../packages/ui/components/staff-idle-limit";

const MINUTE = 60_000;
const ACTIVITY = "/api/auth/activity";

declare global {
  interface Window {
    staffSession?: { ended: boolean; asked: string[] };
  }
}

const requests: string[] = [];
const session = { ended: false, asked: requests };

window.staffSession = session;

function deadlines(now: number) {
  return {
    idleEndsAt: new Date(now + 60 * MINUTE).toISOString(),
    endsAt: new Date(now + 600 * MINUTE).toISOString(),
    checkedAt: new Date(now).toISOString(),
  };
}

window.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  const { pathname } = new URL(url, "http://core.test");

  session.asked.push(`${init?.method ?? "GET"} ${pathname}`);

  if (pathname !== ACTIVITY) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  return session.ended
    ? Response.json({ code: "SESSION_EXPIRED" }, { status: 401 })
    : Response.json(deadlines(Date.now()));
};

const given = deadlines(Date.now());
const keepTheDocument = () => false;

function StaffSessionEndedNoticeFixture() {
  return (
    <>
      <StaffIdleLimit
        appName="Mission Control"
        deadlines={given}
        requestReload={keepTheDocument}
      />
      <main>
        <h1>Care notes</h1>
        <label>
          Note
          <textarea name="note" />
        </label>
        <label>
          <input type="checkbox" name="urgent" defaultChecked />
          Urgent
        </label>
      </main>
    </>
  );
}

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

createRoot(root).render(<StaffSessionEndedNoticeFixture />);
