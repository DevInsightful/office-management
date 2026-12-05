"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";

import { createOrderProcessorAction } from "@/app/actions";

type Processor = { id: number; name: string };

const MENU_MIN_WIDTH = 240;

export function ProcessedBySelect({
  options,
  defaultValue = null,
  onOptionsChange,
  onSelect,
  compact = false,
  ariaLabel = "Processed by",
}: {
  options: Processor[];
  defaultValue?: number | null;
  onOptionsChange: (options: Processor[]) => void;
  // Persists the choice; return false to roll the selection back.
  onSelect: (processedById: number | null) => Promise<boolean>;
  compact?: boolean;
  ariaLabel?: string;
}) {
  const [selectedId, setSelectedId] = useState<number | null>(defaultValue);
  const [open, setOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number; width: number } | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  const selected = options.find((option) => option.id === selectedId) ?? null;

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) closeMenu();
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") closeMenu();
    }
    // The menu is fixed-positioned, so close it rather than let it drift when the page scrolls.
    function handleScroll(event: Event) {
      if (!menuRef.current?.contains(event.target as Node)) closeMenu();
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", closeMenu);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", closeMenu);
    };
  }, [open]);

  useEffect(() => {
    if (creating) newNameRef.current?.focus();
  }, [creating]);

  function openMenu() {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.max(rect.width, MENU_MIN_WIDTH);
    const left = Math.min(rect.left, window.innerWidth - width - 8);
    setMenuPosition({ top: rect.bottom + 4, left: Math.max(8, left), width });
    setOpen(true);
  }

  function closeMenu() {
    setOpen(false);
    setCreating(false);
    setNewName("");
    setError(null);
  }

  function choose(id: number | null) {
    const previous = selectedId;
    setSelectedId(id);
    closeMenu();
    if (id === previous) return;
    startTransition(async () => {
      const ok = await onSelect(id);
      if (!ok) setSelectedId(previous);
    });
  }

  function submitNew() {
    const value = newName.trim();
    if (!value) {
      setError("Enter a name.");
      return;
    }
    startTransition(async () => {
      const result = await createOrderProcessorAction(value);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (!options.some((option) => option.id === result.processor.id)) {
        onOptionsChange(
          [...options, result.processor].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
        );
      }
      const previous = selectedId;
      setSelectedId(result.processor.id);
      closeMenu();
      const ok = await onSelect(result.processor.id);
      if (!ok) setSelectedId(previous);
    });
  }

  const buttonClass = compact
    ? "flex w-full min-w-[140px] items-center justify-between rounded-full border border-slate-200 bg-white px-4 py-2 text-left text-xs font-semibold text-slate-900 outline-none transition hover:border-slate-300 focus:border-amber-400"
    : "flex w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 py-3 text-left text-sm text-slate-900 outline-none transition focus:border-amber-400 focus:ring-4 focus:ring-amber-100";

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={pending && !open}
        onClick={() => (open ? closeMenu() : openMenu())}
        className={`${buttonClass} disabled:opacity-60`}
      >
        <span className={`truncate ${selected ? "" : "font-normal text-slate-400"}`}>
          {pending && !open ? "Saving..." : selected?.name ?? "Not set"}
        </span>
        <span aria-hidden className="ml-2 text-slate-400">▾</span>
      </button>

      {open && menuPosition ? createPortal(
        <div
          ref={menuRef}
          style={{ position: "fixed", top: menuPosition.top, left: menuPosition.left, width: menuPosition.width }}
          className="z-50 overflow-hidden rounded-2xl border border-slate-200 bg-white text-left shadow-lg"
        >
          <ul role="listbox" className="max-h-56 overflow-auto py-1 text-sm">
            <li>
              <button
                type="button"
                role="option"
                aria-selected={selectedId === null}
                onClick={() => choose(null)}
                className="w-full px-4 py-2 text-left text-slate-500 hover:bg-slate-50"
              >
                Not set
              </button>
            </li>
            {options.map((option) => (
              <li key={option.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={option.id === selectedId}
                  onClick={() => choose(option.id)}
                  className={`w-full px-4 py-2 text-left hover:bg-slate-50 ${option.id === selectedId ? "bg-amber-50 font-semibold text-slate-900" : "text-slate-700"}`}
                >
                  {option.name}
                </button>
              </li>
            ))}
            {options.length === 0 ? <li className="px-4 py-2 text-slate-400">No options yet.</li> : null}
          </ul>

          <div className="border-t border-slate-200 p-2">
            {creating ? (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <input
                    ref={newNameRef}
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        submitNew();
                      }
                    }}
                    maxLength={80}
                    placeholder="New name"
                    disabled={pending}
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-amber-400"
                  />
                  <button
                    type="button"
                    onClick={submitNew}
                    disabled={pending}
                    className="rounded-xl bg-slate-950 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:bg-slate-500"
                  >
                    {pending ? "Adding..." : "Add"}
                  </button>
                </div>
                <div className="flex items-center justify-between">
                  {error ? <p role="alert" className="px-1 text-xs text-rose-600">{error}</p> : <span />}
                  <button
                    type="button"
                    onClick={() => { setCreating(false); setNewName(""); setError(null); }}
                    disabled={pending}
                    className="px-1 text-xs text-slate-500 hover:text-slate-700"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="w-full rounded-xl px-3 py-2 text-left text-sm font-semibold text-amber-700 hover:bg-amber-50"
              >
                + Create new
              </button>
            )}
          </div>
        </div>,
        // Rendered on <body> so transformed/blurred ancestors can't offset the fixed position.
        document.body,
      ) : null}
    </div>
  );
}
