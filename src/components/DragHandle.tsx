import { useState, type MouseEvent as ReactMouseEvent } from "react";

export function DragHandle(props: {
  direction: "x" | "y";
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  onCommit?: () => void;
  invert?: boolean;
}) {
  const [active, setActive] = useState(false);

  const onMouseDown = (e: ReactMouseEvent) => {
    e.preventDefault();
    const { direction, value, min, max, onChange, onCommit, invert } = props;
    const startPos = direction === "x" ? e.clientX : e.clientY;
    const startVal = value;
    setActive(true);
    document.body.style.cursor = direction === "x" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
    const move = (ev: MouseEvent) => {
      const pos = direction === "x" ? ev.clientX : ev.clientY;
      const delta = (pos - startPos) * (invert ? -1 : 1);
      onChange(Math.min(max, Math.max(min, startVal + delta)));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setActive(false);
      onCommit?.();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <div
      onMouseDown={onMouseDown}
      className={`${props.direction === "x" ? "drag-handle-x" : "drag-handle-y"} ${active ? "active" : ""}`}
    />
  );
}
