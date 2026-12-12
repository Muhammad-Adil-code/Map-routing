import { useEffect, useId, useState } from "react";
import { api } from "../api/client";
import type { Place } from "../api/types";
import { useDebounced } from "../hooks/useDebounced";

interface Props {
  value: Place | null;
  onChange: (place: Place | null) => void;
  placeholder: string;
  marker: "start" | "end";
}

/** Address field with autocomplete from the backend geocoder. */
export function PlaceInput({ value, onChange, placeholder, marker }: Props) {
  // Initialised from `value`; the parent remounts this field (via key) when it swaps places.
  const [text, setText] = useState(value?.label ?? "");
  const [found, setFound] = useState<{ query: string; places: Place[] }>({ query: "", places: [] });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const query = useDebounced(text, 220);
  const listId = useId();

  const searching = open && query.trim().length >= 3 && query !== value?.label;
  // Only show suggestions that belong to the current query.
  const results = searching && found.query === query ? found.places : [];

  useEffect(() => {
    if (!searching) return;
    const controller = new AbortController();
    api
      .geocode(query, controller.signal)
      .then((places) => {
        setFound({ query, places });
        setActive(0);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [query, searching]);

  const choose = (place: Place) => {
    onChange(place);
    setText(place.label);
    setOpen(false);
  };

  return (
    <div className="place">
      <span className={`place-marker ${marker}`} aria-hidden />
      <input
        value={text}
        placeholder={placeholder}
        role="combobox"
        aria-expanded={open && results.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          if (value) onChange(null);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (!results.length) return;
          if (e.key === "ArrowDown") setActive((i) => (i + 1) % results.length);
          else if (e.key === "ArrowUp") setActive((i) => (i - 1 + results.length) % results.length);
          else if (e.key === "Enter") choose(results[active]);
          else return;
          e.preventDefault();
        }}
      />
      {open && results.length > 0 && (
        <ul className="suggestions" id={listId} role="listbox">
          {results.map((place, index) => (
            <li
              key={`${place.lat},${place.lon}`}
              role="option"
              aria-selected={index === active}
              className={index === active ? "active" : ""}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(place);
              }}
            >
              <strong>{place.label.split(",")[0]}</strong>
              <span>{place.label.split(",").slice(1).join(",")}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
