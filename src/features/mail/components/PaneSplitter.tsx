// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box } from "@mui/material";
import { KeyboardEvent, PointerEvent, useRef } from "react";
import { clampWidth } from "../prefs";

type PaneSplitterProps = {
  label: string;
  // Width of the pane left of the splitter
  value: number;
  limits: { min: number; max: number };
  // While dragging
  onChange: (width: number) => void;
  onCommit: (width: number) => void;
};

const KEY_STEP = 16;

const PaneSplitter = ({ label, value, limits, onChange, onCommit }: PaneSplitterProps) => {
  const drag = useRef<{ x: number; start: number; width: number } | null>(null);

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, start: value, width: value };
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current.width = clampWidth(drag.current.start + e.clientX - drag.current.x, limits);
    onChange(drag.current.width);
  };

  const handlePointerUp = () => {
    if (!drag.current) return;
    onCommit(drag.current.width);
    drag.current = null;
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    let next: number;
    switch (e.key) {
    case "ArrowLeft": next = value - KEY_STEP; break;
    case "ArrowRight": next = value + KEY_STEP; break;
    case "Home": next = limits.min; break;
    case "End": next = limits.max; break;
    default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    onCommit(clampWidth(next, limits));
  };

  return (
    <Box
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      sx={{
        // Covers the pane border and a strip right of it, the scrollbar on the left stays free
        width: 5,
        ml: "-1px",
        mr: "-4px",
        flexShrink: 0,
        position: "relative",
        zIndex: 2,
        cursor: "col-resize",
        touchAction: "none",
        outline: "none",
        "&::after": { content: '""', position: "absolute", top: 0, bottom: 0, left: 0, width: 3, bgcolor: "primary.main", opacity: 0, transition: "opacity .15s" },
        "&:hover::after, &:active::after, &:focus-visible::after": { opacity: 0.6 },
      }}
    />
  );
};

export default PaneSplitter;
