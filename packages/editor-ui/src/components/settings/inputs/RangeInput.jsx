import { useRef, useState } from "react";
import Slider from "rc-slider";
import "rc-slider/assets/index.css";

/**
 * RangeInput component
 * Renders a styled range slider with numeric input
 */
export default function RangeInput({ id, value = 0, onChange, min = 0, max = 100, step = 1, unit = "" }) {
  const clamp = (val) => Math.max(min, Math.min(val, max));
  const [localValue, setLocalValue] = useState(value);
  const [inputText, setInputText] = useState(String(value));
  const [lastValue, setLastValue] = useState(value);
  const isDraggingRef = useRef(false);

  // A stored value changed from outside (undo, another widget) replaces the one shown.
  if (!Object.is(value, lastValue)) {
    setLastValue(value);
    setLocalValue(value);
    setInputText(String(value));
  }

  const commitIfChanged = (nextValue) => {
    if (!Object.is(nextValue, value)) {
      onChange(nextValue);
    }
  };

  const handleSliderChange = (newValue) => {
    const clampedValue = clamp(newValue);
    setLocalValue(clampedValue);
    setInputText(String(clampedValue));

    if (!isDraggingRef.current) {
      // Keyboard or single click without drag commits immediately
      commitIfChanged(clampedValue);
    }
  };

  const handleSliderChangeComplete = (newValue) => {
    const clampedValue = clamp(newValue);
    setLocalValue(clampedValue);
    setInputText(String(clampedValue));
    isDraggingRef.current = false;
    commitIfChanged(clampedValue);
  };

  const handleInputChange = (e) => {
    const raw = e.target.value;
    setInputText(raw);
    if (raw === "" || raw === "-") return;

    const parsed = Number(raw);
    if (Number.isNaN(parsed)) return;

    const clampedValue = clamp(parsed);
    setLocalValue(clampedValue);
    if (clampedValue !== parsed) {
      setInputText(String(clampedValue));
    }
    commitIfChanged(clampedValue);
  };

  const handleInputBlur = () => {
    const parsed = inputText === "" ? min : Number(inputText);
    const clampedValue = Number.isNaN(parsed) ? clamp(localValue) : clamp(parsed);
    setLocalValue(clampedValue);
    setInputText(String(clampedValue));
    commitIfChanged(clampedValue);
  };

  return (
    <div className="flex items-center gap-3">
      <div
        className="flex-1 px-[9px]"
        onPointerDown={() => {
          isDraggingRef.current = true;
        }}
      >
        <Slider
          value={localValue}
          min={min}
          max={max}
          step={step}
          onChange={handleSliderChange}
          onChangeComplete={handleSliderChangeComplete}
          styles={{
            rail: { backgroundColor: "#e2e8f0", height: 6 },
            track: { backgroundColor: "#e0006d", height: 6 },
            handle: {
              backgroundColor: "#e0006d",
              border: "2px solid #ffffff",
              opacity: 1,
              width: "18px",
              height: "18px",
              marginTop: "-6px",
            },
          }}
        />
      </div>
      <div className="flex shrink-0 items-center">
        <input
          type="number"
          id={id}
          value={inputText}
          min={min}
          max={max}
          step={step}
          onChange={handleInputChange}
          onBlur={handleInputBlur}
          className="form-input w-16 text-center"
        />
        {unit && <span className="ml-1.5 text-sm text-slate-500">{unit}</span>}
      </div>
    </div>
  );
}
