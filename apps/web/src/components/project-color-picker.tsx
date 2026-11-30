import { PROJECT_COLORS, type ProjectColor } from "@kiste/core";
import { useTranslation } from "react-i18next";
import { Crate } from "@/components/crate";
import { SegmentedControl } from "@/components/ui/segmented-control";

/**
 * Die Farbe eines Projekts (ADR 0029, Abschnitt 3): die zehn Kisten der Palette als Umschalter (Radiogruppe mit dem Namen
 * `label`). Jede Kiste trägt den Namen ihrer Farbe für Screenreader und als Tooltip; die gewählte steht mit Namen als Text
 * daneben, damit die Wahl nie nur an der Farbe hängt. Die Pfeile wählen sofort, gespeichert wird mit dem Formular.
 */
export function ProjectColorPicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: ProjectColor;
  onChange: (color: ProjectColor) => void;
}) {
  const { t } = useTranslation();
  const options = PROJECT_COLORS.map((color) => {
    const name = t(`projectColors.${color}`);
    return {
      value: color,
      title: name,
      // `relative`, damit der unsichtbare Name (absolut) in der Kiste bleibt und die Zeile nicht verbreitert.
      label: (
        <span className="relative inline-flex">
          <Crate color={color} size="sm" />
          <span className="sr-only">{name}</span>
        </span>
      ),
    };
  });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <SegmentedControl label={label} options={options} value={value} onChange={onChange} />
      <span className="text-sm" data-slot="color-name">
        {t(`projectColors.${value}`)}
      </span>
    </div>
  );
}
