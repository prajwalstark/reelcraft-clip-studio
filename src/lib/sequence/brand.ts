// Brand kits: a channel's colours, font and logo, kept in this browser (IndexedDB) and put into
// every title, caption and logo bug. Projects remember which kit they use; the kit itself
// (with its font and logo files) stays in the browser, like the looks library.
import { useSyncExternalStore } from "react";
import { FONTS, type FontId, type Title } from "./titles";

export type Corner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
export interface BrandKit {
  id: string;
  name: string;
  colors: {
    /** Words of titles and captions. */
    text: string;
    /** Boxes behind titles (lower thirds, boxed captions). */
    primary: string;
    /** Highlights: labels, stickers. */
    accent: string;
    /** Text outlines. */
    outline: string;
  };
  /** Built-in fallback font, and the look when there's no font file. */
  font: FontId;
  /** Your own font file (woff2/woff/ttf/otf). */
  fontFile?: { name: string; blob: Blob } | undefined;
  logo?: { name: string; blob: Blob } | undefined;
  logoCorner: Corner;
  /** Logo width as a share of the frame width. */
  logoSize: number;
  logoOpacity: number;
  addedAt: number;
}

export const MAX_FONT_BYTES = 5e6;
export const MAX_LOGO_BYTES = 5e6;
const HEX = /^#[0-9a-f]{6}$/i;

export const DEFAULT_KIT: Omit<BrandKit, "id" | "name" | "addedAt"> = {
  colors: { text: "#ffffff", primary: "#0b0d12", accent: "#b7f26a", outline: "#000000" },
  font: "sans",
  logoCorner: "top-right",
  logoSize: 0.12,
  logoOpacity: 0.9,
};

/** The family name a kit's own font is registered under (see titles' BRAND_FONT). */
export const kitFamily = (kit: Pick<BrandKit, "id">) =>
  `ReelBrand ${kit.id.replace(/[^A-Za-z0-9-]/g, "").slice(0, 40)}`;

/** Clean a stored or edited kit: bad colours and values fall back to the defaults. */
export function readKit(v: unknown): BrandKit | null {
  if (!v || typeof v !== "object") return null;
  const k = v as Record<string, unknown>;
  if (typeof k["id"] !== "string" || !k["id"] || typeof k["name"] !== "string") return null;
  const c = (k["colors"] ?? {}) as Record<string, unknown>;
  const color = (name: keyof BrandKit["colors"]) =>
    typeof c[name] === "string" && HEX.test(c[name] as string)
      ? (c[name] as string).toLowerCase()
      : DEFAULT_KIT.colors[name];
  const num = (name: "logoSize" | "logoOpacity", lo: number, hi: number) =>
    typeof k[name] === "number" && Number.isFinite(k[name])
      ? Math.min(hi, Math.max(lo, k[name] as number))
      : DEFAULT_KIT[name];
  const file = (x: unknown) =>
    x && typeof x === "object" && (x as { blob?: unknown }).blob instanceof Blob
      ? {
          name: String((x as { name?: unknown }).name ?? "file").slice(0, 120),
          blob: (x as { blob: Blob }).blob,
        }
      : undefined;
  const fontFile = file(k["fontFile"]),
    logo = file(k["logo"]);
  return {
    id: k["id"],
    name: k["name"].slice(0, 60) || "Brand kit",
    colors: {
      text: color("text"),
      primary: color("primary"),
      accent: color("accent"),
      outline: color("outline"),
    },
    font: FONTS.some((f) => f.id === k["font"]) ? (k["font"] as FontId) : DEFAULT_KIT.font,
    ...(fontFile ? { fontFile } : {}),
    ...(logo ? { logo } : {}),
    logoCorner: (["top-left", "top-right", "bottom-left", "bottom-right"] as const).includes(
      k["logoCorner"] as Corner,
    )
      ? (k["logoCorner"] as Corner)
      : DEFAULT_KIT.logoCorner,
    logoSize: num("logoSize", 0.03, 0.5),
    logoOpacity: num("logoOpacity", 0.1, 1),
    addedAt: typeof k["addedAt"] === "number" ? k["addedAt"] : 0,
  };
}

// ---------- applying a kit ----------
/** The kit's font and colours for a title, keeping its layout, size and animations. */
export function brandTitle(t: Title, kit: BrandKit): Title {
  const next: Title = {
    ...t,
    font: kit.font,
    color: kit.colors.text,
    outlineColor: kit.colors.outline,
    ...(t.background !== null ? { background: kit.colors.primary } : {}),
  };
  if (kit.fontFile) next.brandFont = kitFamily(kit);
  else delete next.brandFont;
  return next;
}

/** A preset's look in the kit's colours (the Label preset uses the accent colour). */
export function brandPreset(preset: Partial<Title>, kit: BrandKit): Partial<Title> {
  // A coloured box with dark words is a label: it takes the accent colour and keeps its words.
  const label = !!preset.background && !!preset.color && preset.color !== "#ffffff";
  const out: Partial<Title> = {
    ...preset,
    font: kit.font,
    brandFont: kit.fontFile ? kitFamily(kit) : undefined,
    outlineColor: kit.colors.outline,
  };
  if (!label) out.color = kit.colors.text;
  if (preset.background) out.background = label ? kit.colors.accent : kit.colors.primary;
  return out;
}

/** Where the logo bug sits: its centre (fractions of the frame) for a corner and size. */
export function logoPlacement(
  kit: Pick<BrandKit, "logoCorner" | "logoSize">,
  frame: { width: number; height: number },
  logo: { width: number; height: number },
) {
  const margin = 0.04 * Math.min(frame.width, frame.height);
  const w = kit.logoSize * frame.width,
    h = (w * logo.height) / Math.max(1, logo.width);
  const left = kit.logoCorner.endsWith("left");
  const top = kit.logoCorner.startsWith("top");
  // Scale relative to "contain" (how the compositor fits an image to the frame).
  const contain = Math.min(frame.width / logo.width, frame.height / logo.height);
  return {
    x: (left ? margin + w / 2 : frame.width - margin - w / 2) / frame.width,
    y: (top ? margin + h / 2 : frame.height - margin - h / 2) / frame.height,
    scale: w / (logo.width * contain),
  };
}

// ---------- the kit library (IndexedDB) ----------
const DB = "reelcraft-brand";
const STORE = "kits";
let kits: BrandKit[] = [];
let loaded: Promise<void> | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export const getKits = () => kits;
export const getKit = (id: string | null | undefined) =>
  id ? (kits.find((k) => k.id === id) ?? null) : null;
export function useBrandKits() {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => kits,
    () => kits,
  );
}

let dbPromise: Promise<IDBDatabase> | null = null;
function db() {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB unavailable"));
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Could not open brand kits"));
  }).catch((e) => {
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}
async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>) {
  const d = await db();
  return new Promise<T>((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = run(t.objectStore(STORE));
    let result: T;
    req.onsuccess = () => (result = req.result);
    t.oncomplete = () => resolve(result);
    t.onabort = t.onerror = () => reject(t.error ?? req.error ?? new Error("Brand kits failed"));
  });
}

/** Font families already registered with the document. */
const registered = new Set<string>();
/** Register a kit's own font so titles can use it. Resolves false if the font can't load. */
export async function registerKitFont(kit: BrandKit) {
  if (!kit.fontFile || typeof FontFace === "undefined" || typeof document === "undefined")
    return false;
  const family = kitFamily(kit);
  if (registered.has(family)) return true;
  try {
    const face = new FontFace(family, await kit.fontFile.blob.arrayBuffer());
    await face.load();
    document.fonts.add(face);
    registered.add(family);
    return true;
  } catch {
    return false;
  }
}

/** Load the library once per page and register the kits' fonts. */
export function loadKits() {
  loaded ??= tx<unknown[]>("readonly", (s) => s.getAll())
    .then(async (rows) => {
      kits = rows
        .map(readKit)
        .filter((k): k is BrandKit => !!k)
        .sort((a, b) => a.addedAt - b.addedAt);
      emit();
      await Promise.all(kits.map(registerKitFont));
    })
    .catch(() => {});
  return loaded;
}

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/** Create a kit with default colours. */
export async function createKit(name: string): Promise<BrandKit> {
  const kit = readKit({
    ...DEFAULT_KIT,
    id: uid(),
    name: name.trim() || "My brand",
    addedAt: Date.now(),
  })!;
  await saveKit(kit);
  return kit;
}

/** Save (add or replace) a kit. */
export async function saveKit(kit: BrandKit) {
  const clean = readKit(kit);
  if (!clean) throw new Error("That brand kit isn't valid.");
  kits = [...kits.filter((k) => k.id !== clean.id), clean].sort((a, b) => a.addedAt - b.addedAt);
  emit();
  await tx("readwrite", (s) => s.put(clean)).catch(() => {
    /* kept for this session if storage is unavailable */
  });
  if (clean.fontFile) await registerKitFont(clean);
  return clean;
}

export async function deleteKit(id: string) {
  kits = kits.filter((k) => k.id !== id);
  emit();
  await tx("readwrite", (s) => s.delete(id)).catch(() => {});
}

/** Check a font file before saving it to a kit; throws a readable error. */
export async function checkFontFile(file: File) {
  if (!/\.(woff2?|ttf|otf)$/i.test(file.name))
    throw new Error("Choose a .woff2, .woff, .ttf or .otf font file.");
  if (file.size > MAX_FONT_BYTES) throw new Error("That font file is too large (max 5 MB).");
  if (typeof FontFace !== "undefined") {
    try {
      await new FontFace("ReelBrand check", await file.arrayBuffer()).load();
    } catch {
      throw new Error("That file couldn't be read as a font.");
    }
  }
}

/** Check a logo image before saving it; throws a readable error. */
export function checkLogoFile(file: File) {
  if (!/^image\/(png|jpeg|webp|svg\+xml|gif)$/.test(file.type))
    throw new Error("Choose a PNG, JPEG, WebP, SVG or GIF image for the logo.");
  if (file.size > MAX_LOGO_BYTES) throw new Error("That logo is too large (max 5 MB).");
}
