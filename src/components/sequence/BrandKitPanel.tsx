import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import {
  type BrandKit,
  type Corner,
  checkFontFile,
  checkLogoFile,
  createKit,
  deleteKit,
  kitFamily,
  saveKit,
  useBrandKits,
} from "@/lib/sequence/brand";
import type { Sequence } from "@/lib/sequence/model";
import { FONTS, type FontId } from "@/lib/sequence/titles";

const COLOURS: { key: keyof BrandKit["colors"]; label: string }[] = [
  { key: "text", label: "Text" },
  { key: "primary", label: "Boxes" },
  { key: "accent", label: "Accent" },
  { key: "outline", label: "Outline" },
];
const CORNERS: { id: Corner; label: string }[] = [
  { id: "top-left", label: "Top left" },
  { id: "top-right", label: "Top right" },
  { id: "bottom-left", label: "Bottom left" },
  { id: "bottom-right", label: "Bottom right" },
];

function pick(accept: string, onFile: (f: File) => void) {
  const i = document.createElement("input");
  i.type = "file";
  i.accept = accept;
  i.onchange = () => i.files?.[0] && onFile(i.files[0]);
  i.click();
}

/** A small object URL for a blob, revoked when it changes. */
function useBlobUrl(blob: Blob | undefined) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!blob) return setUrl("");
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

/**
 * Brand kits: a channel's colours, font and logo, kept in this browser. Choose the project's
 * kit, edit it, restyle every title and caption with it, or put its logo on the video.
 */
export function BrandKitPanel({
  sequence,
  setProjectKit,
  onApplyAll,
  onAddLogo,
  onClose,
}: {
  sequence: Sequence;
  setProjectKit: (id: string | undefined) => void;
  onApplyAll: (kit: BrandKit) => void;
  onAddLogo: (kit: BrandKit) => void;
  onClose: () => void;
}) {
  const uid = useId();
  const kits = useBrandKits();
  const kit = kits.find((k) => k.id === sequence.brandKitId);
  const logoUrl = useBlobUrl(kit?.logo?.blob);
  const titles = sequence.items.filter((c) => c.title).length;
  const update = (patch: Partial<BrandKit>) => kit && void saveKit({ ...kit, ...patch });

  const newKit = async () => {
    const name = window.prompt("Name this brand kit (e.g. your channel's name):", "My channel");
    if (name === null) return;
    const k = await createKit(name);
    setProjectKit(k.id);
  };
  const remove = () => {
    if (
      !kit ||
      !window.confirm(
        `Delete the brand kit “${kit.name}” from this browser? Titles keep their colours.`,
      )
    )
      return;
    setProjectKit(undefined);
    void deleteKit(kit.id);
  };

  return (
    <section className="seq-autocap seq-brand" aria-labelledby={`${uid}-h`}>
      <header>
        <h2 id={`${uid}-h`}>Brand kit</h2>
        <span className="seq-badge">Kept in this browser</span>
        <button type="button" aria-label="Close brand kit" onClick={onClose}>
          ✕
        </button>
      </header>
      <p className="seq-subtle">
        Colours, font and logo for a channel. New titles, presets and auto-captions in this project
        use the chosen kit.
      </p>
      <div className="seq-actions seq-brand-bar">
        <label className="seq-field">
          Kit for this project
          <select
            value={kit?.id ?? ""}
            onChange={(e) => setProjectKit(e.target.value || undefined)}
          >
            <option value="">None</option>
            {kits.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => void newKit()}>
          New kit…
        </button>
        {kit && (
          <button type="button" onClick={remove}>
            Delete kit
          </button>
        )}
        {sequence.brandKitId && !kit && (
          <span className="seq-error">
            This project's kit isn't in this browser — choose another or make a new one.
          </span>
        )}
      </div>
      {kit && (
        <>
          <div className="seq-brand-grid">
            <label className="seq-field">
              Name
              <input
                value={kit.name}
                maxLength={60}
                onChange={(e) => update({ name: e.target.value })}
              />
            </label>
            {COLOURS.map(({ key, label }) => (
              <label key={key} className="seq-field">
                {label}
                <input
                  type="color"
                  value={kit.colors[key]}
                  onChange={(e) => update({ colors: { ...kit.colors, [key]: e.target.value } })}
                />
              </label>
            ))}
            <label className="seq-field">
              Font
              <select value={kit.font} onChange={(e) => update({ font: e.target.value as FontId })}>
                {FONTS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="seq-field">
              Own font
              <div className="seq-actions">
                <button
                  type="button"
                  onClick={() =>
                    pick(".woff2,.woff,.ttf,.otf", async (f) => {
                      try {
                        await checkFontFile(f);
                        await saveKit({ ...kit, fontFile: { name: f.name, blob: f } });
                        toast.success(`Using ${f.name} for this kit.`);
                      } catch (e) {
                        toast.error((e as Error).message);
                      }
                    })
                  }
                >
                  {kit.fontFile ? "Replace…" : "Upload…"}
                </button>
                {kit.fontFile && (
                  <button type="button" onClick={() => update({ fontFile: undefined })}>
                    Remove
                  </button>
                )}
              </div>
              {kit.fontFile && <small className="seq-subtle">{kit.fontFile.name}</small>}
            </div>
          </div>
          <div
            className="seq-brand-preview"
            style={{
              fontFamily: `${kit.fontFile ? `"${kitFamily(kit)}", ` : ""}${FONTS.find((f) => f.id === kit.font)!.family}`,
            }}
            aria-label="Preview"
          >
            <span style={{ color: kit.colors.text, WebkitTextStroke: `1px ${kit.colors.outline}` }}>
              Big title
            </span>
            <span style={{ color: kit.colors.text, background: kit.colors.primary }}>
              Lower third
            </span>
            <span style={{ color: "#0b0d12", background: kit.colors.accent }}>Label</span>
            {logoUrl && <img src={logoUrl} alt={`${kit.name} logo`} />}
          </div>
          <div className="seq-brand-grid">
            <div className="seq-field">
              Logo
              <div className="seq-actions">
                <button
                  type="button"
                  onClick={() =>
                    pick("image/png,image/jpeg,image/webp,image/svg+xml,image/gif", (f) => {
                      try {
                        checkLogoFile(f);
                        void saveKit({ ...kit, logo: { name: f.name, blob: f } });
                      } catch (e) {
                        toast.error((e as Error).message);
                      }
                    })
                  }
                >
                  {kit.logo ? "Replace…" : "Upload…"}
                </button>
                {kit.logo && (
                  <button type="button" onClick={() => update({ logo: undefined })}>
                    Remove
                  </button>
                )}
              </div>
            </div>
            <label className="seq-field">
              Logo corner
              <select
                value={kit.logoCorner}
                onChange={(e) => update({ logoCorner: e.target.value as Corner })}
              >
                {CORNERS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="seq-field seq-slider">
              <span>
                Logo size<output>{Math.round(kit.logoSize * 100)}% of width</output>
              </span>
              <input
                type="range"
                min={3}
                max={50}
                value={Math.round(kit.logoSize * 100)}
                onChange={(e) => update({ logoSize: Number(e.target.value) / 100 })}
              />
            </label>
            <label className="seq-field seq-slider">
              <span>
                Logo opacity<output>{Math.round(kit.logoOpacity * 100)}%</output>
              </span>
              <input
                type="range"
                min={10}
                max={100}
                value={Math.round(kit.logoOpacity * 100)}
                onChange={(e) => update({ logoOpacity: Number(e.target.value) / 100 })}
              />
            </label>
          </div>
          <div className="seq-actions">
            <button
              type="button"
              className="seq-primary"
              disabled={!titles}
              onClick={() => onApplyAll(kit)}
            >
              Apply to all titles & captions{titles ? ` (${titles})` : ""}
            </button>
            <button
              type="button"
              disabled={!kit.logo || !sequence.items.some((c) => !c.title)}
              onClick={() => onAddLogo(kit)}
            >
              Add logo to video
            </button>
          </div>
        </>
      )}
    </section>
  );
}
