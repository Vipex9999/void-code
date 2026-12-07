// Void Code: approval cards for Computer Use in threads whose provider does not pass MCP elicitations on to T3 Code
// (Antigravity, the Gemini CLI). Their MCP server leaves the card with the Computer Use service on this PC and waits;
// the open thread asks the service for its cards, shows them at the end of the timeline and sends the answer.
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { memo, useEffect, useRef, useState } from "react";

import { isWindowsPlatform } from "../../lib/utils";
import { VoidComputerCardView } from "./VoidComputerAccessCard";
import { WorkLogBlock } from "./WorkLog";
import {
  type VoidComputerWindowAsk,
  answerVoidComputerAsk,
  fetchVoidComputerAsks,
} from "./voidComputerCard";

// Often enough that a card shows right after the agent asks; rarely while the service is not there.
const POLL_MS = 1_500;
const IDLE_POLL_MS = 15_000;

const sameAsks = (a: readonly VoidComputerWindowAsk[], b: readonly VoidComputerWindowAsk[]) =>
  a.length === b.length && a.every((ask, index) => ask.id === b[index]?.id);

// MessagesTimeline keys this on the thread, so a thread's cards never show in another one.
export const VoidComputerWindowCards = memo(function VoidComputerWindowCards({
  threadKey,
  canOperate,
}: {
  threadKey: string;
  canOperate: boolean;
}) {
  const threadId = parseScopedThreadKey(threadKey)?.threadId ?? null;
  const [asks, setAsks] = useState<readonly VoidComputerWindowAsk[]>([]);
  const [answering, setAnswering] = useState<ReadonlySet<string>>(() => new Set());
  // Cards answered here: a poll that was already on its way must not bring one back.
  const answered = useRef<Set<string>>(new Set());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the Computer Use service on this PC (a timer and a local HTTP endpoint) for this thread's cards while mounted
  useEffect(() => {
    // Computer Use runs on Windows only; elsewhere nothing listens on its port.
    if (!threadId || !isWindowsPlatform(navigator.platform)) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const found = await fetchVoidComputerAsks(threadId);
      if (stopped) return;
      const next = (found ?? []).filter((ask) => !answered.current.has(ask.id));
      setAsks((current) => (sameAsks(current, next) ? current : next));
      timer = setTimeout(() => void poll(), found === null ? IDLE_POLL_MS : POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [threadId]);

  if (asks.length === 0) return null;

  const answer = async (
    id: string,
    accept: boolean,
    apps: string[] = [],
    extras: Parameters<typeof answerVoidComputerAsk>[3] = [],
  ) => {
    setAnswering((current) => new Set(current).add(id));
    const delivered = await answerVoidComputerAsk(id, accept, apps, extras);
    setAnswering((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
    if (delivered) {
      answered.current.add(id);
      setAsks((current) => current.filter((ask) => ask.id !== id));
    }
    return delivered;
  };

  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane overflow-x-clip" data-timeline-root="true">
        <WorkLogBlock>
          {asks.map((ask) => (
            <VoidComputerCardView
              key={ask.id}
              card={ask.card}
              live
              disabled={!canOperate || answering.has(ask.id)}
              onDecline={() => void answer(ask.id, false)}
              onAccept={(apps, extras) => answer(ask.id, true, apps, extras)}
            />
          ))}
        </WorkLogBlock>
      </div>
    </div>
  );
});
