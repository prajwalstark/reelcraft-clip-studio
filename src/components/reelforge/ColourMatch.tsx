import { useEffect, useId, useRef, useState } from "react";
import { Pipette } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export type MatchReference = { kind: "clip"; id: string } | { kind: "image"; file: File };
export interface MatchOption {
  id: string;
  label: string;
}

const STILL = "__still__";
const field = "w-full rounded border bg-background p-2 text-xs";

/**
 * Colour match: pick another shot (or a still image) and make this clip's colour match it.
 * The host samples frames and commits the new grade; this handles the choice, busy state,
 * cancellation and errors. `onMatch` resolves to a short summary for the toast.
 */
export function ColourMatch({
  options,
  onMatch,
  disabledReason,
}: {
  options: MatchOption[];
  onMatch: (ref: MatchReference, amount: number, signal: AbortSignal) => Promise<string>;
  /** Why matching can't run right now (e.g. the source isn't loaded), or null. */
  disabledReason?: string | null | undefined;
}) {
  const titleId = useId();
  const [choice, setChoice] = useState(options[0]?.id ?? STILL);
  const [amount, setAmount] = useState(1);
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  // Keep the choice valid as clips come and go.
  const value =
    choice === STILL || options.some((o) => o.id === choice) ? choice : (options[0]?.id ?? STILL);
  useEffect(() => () => abort.current?.abort(), []);

  const run = async (ref: MatchReference) => {
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setBusy(true);
    try {
      toast.success(await onMatch(ref, amount, ctrl.signal));
    } catch (err) {
      if (!ctrl.signal.aborted)
        toast.error(err instanceof Error ? err.message : "Colour match failed.");
    } finally {
      if (abort.current === ctrl) {
        abort.current = null;
        setBusy(false);
      }
    }
  };

  return (
    <section aria-labelledby={titleId} className="space-y-2 rounded-lg border p-3">
      <h3 id={titleId} className="flex items-center gap-1.5 text-xs font-semibold">
        <Pipette className="h-3.5 w-3.5" /> Colour match
      </h3>
      <p className="text-[11px] text-muted-foreground">
        Match this clip&apos;s colour and exposure to another shot. The result is ordinary R, G and
        B curves you can fine-tune below; Undo reverts it.
      </p>
      <label className="block text-xs">
        Match to
        <select
          aria-label="Match to"
          className={field}
          value={value}
          disabled={busy}
          onChange={(e) => setChoice(e.target.value)}
        >
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
          <option value={STILL}>A still image…</option>
        </select>
      </label>
      <label className="block space-y-1 text-xs">
        <span>
          Strength <b className="float-right tc">{Math.round(amount * 100)}%</b>
        </span>
        <input
          aria-label="Match strength"
          className="w-full"
          type="range"
          min={0.1}
          max={1}
          step={0.05}
          value={amount}
          disabled={busy}
          onChange={(e) => setAmount(e.target.valueAsNumber)}
        />
      </label>
      <input
        ref={picker}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label="Reference image"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void run({ kind: "image", file });
        }}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          className="h-7 text-[11px]"
          disabled={busy || !!disabledReason}
          onClick={() =>
            value === STILL ? picker.current?.click() : void run({ kind: "clip", id: value })
          }
        >
          {busy ? "Matching…" : "Match colour"}
        </Button>
        {busy && (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-[11px]"
            onClick={() => abort.current?.abort()}
          >
            Cancel
          </Button>
        )}
      </div>
      {disabledReason && <p className="text-[11px] text-muted-foreground">{disabledReason}</p>}
    </section>
  );
}
