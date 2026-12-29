// Void Code: the tour "Look around", four short stations over the real app (places: voidTour.ts). Esc ends it, the arrow
// keys turn the page, and the focus stays in the card.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useGT } from "gt-react";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../ui/button";
import {
  findTourTarget,
  placeTourCard,
  type TourBox,
  type TourStation,
  tourStations,
} from "./voidTour";

/** Room between a target and its gold line. */
const RING = 5;

interface Place {
  readonly target: TourBox | null;
  readonly card: { readonly left: number; readonly top: number };
}

export function VoidTour({ onClose }: { readonly onClose: () => void }) {
  const gt = useGT();
  // Decided once: a station must not come or go while someone reads "2 of 4".
  const [stations] = useState(() => tourStations(findTourTarget));
  const [index, setIndex] = useState(0);
  const [place, setPlace] = useState<Place | null>(null);
  // As state: the dialog puts its card into the page only after this component has drawn once.
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const station = stations[index] ?? stations[0]!;
  const last = index === stations.length - 1;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the target and the card before the station paints, and again when the window changes its size
  useLayoutEffect(() => {
    if (card === null) return;
    const measure = () => {
      const target = findTourTarget(station);
      setPlace({
        target,
        card: placeTourCard(
          target,
          { width: card.offsetWidth, height: card.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [card, station]);

  const texts: Record<TourStation, readonly [title: string, ...text: string[]]> = {
    threads: [
      gt`Your threads`,
      gt`A thread is a conversation with an agent. Several can work at the same time.`,
    ],
    tasks: [
      gt`Give tasks here`,
      gt`Write in plain words what you need. With @ you add files. Below you choose the model.`,
      gt`With “Full access” the agent works without asking you before each step. If you would rather be asked, change it there.`,
    ],
    panels: [
      gt`Beside the chat`,
      gt`These buttons open the details of the thread, a terminal and a panel at the side, for example for changed files.`,
    ],
    settings: [
      gt`Settings`,
      gt`Everything else is in here. The search understands everyday words too.`,
    ],
  };
  const [title, ...paragraphs] = texts[station];

  const turn = (to: number) => {
    if (to < 0 || to >= stations.length) return;
    setIndex(to);
    // "Back" is gone on the first station; the focus must not go with it.
    nextRef.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    turn(index + step);
  };

  return (
    <DialogPrimitive.Root open disablePointerDismissal onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        {place?.target ? (
          <div
            aria-hidden
            data-void-tour-ring={station}
            className="pointer-events-none fixed z-50 rounded-xl text-black/60 outline outline-void-gold/70"
            style={{
              // Everything around the place goes dark, as far as any screen reaches.
              boxShadow: "0 0 0 200vmax currentColor",
              left: place.target.left - RING,
              top: place.target.top - RING,
              width: place.target.width + 2 * RING,
              height: place.target.height + 2 * RING,
            }}
          />
        ) : (
          <div aria-hidden className="pointer-events-none fixed inset-0 z-50 bg-black/60" />
        )}
        <DialogPrimitive.Popup
          ref={setCard}
          initialFocus={nextRef}
          data-void-tour-card={station}
          onKeyDown={onKeyDown}
          className="fixed z-50 flex max-h-[calc(100dvh-1.5rem)] w-80 max-w-[calc(100vw-1.5rem)] flex-col overflow-y-auto rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg outline-none [-webkit-app-region:no-drag]"
          style={place ? place.card : { left: 0, top: 0, visibility: "hidden" }}
        >
          <div aria-live="polite">
            <div className="flex items-baseline justify-between gap-3">
              <DialogPrimitive.Title className="text-sm font-semibold">
                {title}
              </DialogPrimitive.Title>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {gt`${{ done: index + 1 }} of ${{ total: stations.length }}`}
              </span>
            </div>
            <DialogPrimitive.Description
              render={<div />}
              className="mt-1.5 space-y-2 text-sm leading-relaxed text-pretty text-muted-foreground"
            >
              {paragraphs.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </DialogPrimitive.Description>
          </div>
          <div className="mt-4 flex items-center gap-2">
            {last ? null : (
              <Button size="sm" variant="ghost" className="-ms-2" onClick={onClose}>
                {gt`End tour`}
              </Button>
            )}
            <span className="flex-1" />
            {index > 0 ? (
              <Button size="sm" variant="outline" onClick={() => turn(index - 1)}>
                {gt`Back`}
              </Button>
            ) : null}
            <Button ref={nextRef} size="sm" onClick={() => (last ? onClose() : turn(index + 1))}>
              {last ? gt`Done` : gt`Next`}
            </Button>
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
