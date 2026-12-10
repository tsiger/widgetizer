import { useState, useRef, useEffect } from "react";
import { ChevronDown } from "lucide-react";
import ComboboxOptionList from "./ComboboxOptionList.jsx";
import ComboboxLanguageBadge from "./ComboboxLanguageBadge.jsx";
import { useIsMultilang } from "../../stores/projectStore";

export default function Combobox({ options, value, onChange, placeholder, notice, inputRef }) {
  const [isOpen, setIsOpen] = useState(false);
  // The text being typed, null when none is. It stays as typed until the field is left:
  // the value can come back as a page as soon as the text names one ("about.html", on the
  // way to "about.html#team"), and showing its name would change the text mid-word.
  const [draft, setDraft] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const containerRef = useRef(null);
  const isMultilang = useIsMultilang();
  const selectedOption = options.find((option) => option.value === value);
  const displayValue = draft ?? (selectedOption ? selectedOption.label : value || "");
  // Only while the field shows the selected target, not text being typed over it.
  const badgeLanguage =
    isMultilang && selectedOption && displayValue === selectedOption.label ? selectedOption.language : undefined;

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false);
        setDraft(null);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  const handleInputChange = (e) => {
    const text = e.target.value;
    setSearchTerm(text);
    setDraft(text);
    onChange(text);
    if (!isOpen) {
      setIsOpen(true);
    }
  };

  const handleOptionClick = (option) => {
    onChange(option.value);
    setDraft(null);
    setIsOpen(false);
    setSearchTerm("");
  };

  const toggleDropdown = () => {
    setIsOpen(!isOpen);
    setSearchTerm("");
  };

  const filteredOptions =
    searchTerm === ""
      ? options
      : options.filter((option) => option.label.toLowerCase().includes(searchTerm.toLowerCase()));

  return (
    <div className="relative" ref={containerRef}>
      <div className="relative">
        <input
          ref={inputRef}
          type="text"
          value={displayValue}
          onChange={handleInputChange}
          onFocus={() => {
            setIsOpen(true);
            setSearchTerm("");
          }}
          onBlur={() => setDraft(null)}
          placeholder={placeholder}
          className={`form-input w-full ${badgeLanguage ? "pr-20" : "pr-10"}`}
        />
        {badgeLanguage && <ComboboxLanguageBadge language={badgeLanguage} />}
        <button
          type="button"
          onClick={toggleDropdown}
          className="absolute inset-y-0 right-0 flex items-center rounded-r-md px-2 focus:outline-none"
        >
          <ChevronDown className={`h-5 w-5 text-slate-400 transition-transform ${isOpen ? "rotate-180" : ""}`} />
        </button>
      </div>

      {isOpen && (
        <ComboboxOptionList
          options={filteredOptions}
          onSelect={handleOptionClick}
          emptyText="No matching pages found. Type to add a custom link."
          notice={notice}
          className="z-10"
        />
      )}
    </div>
  );
}
