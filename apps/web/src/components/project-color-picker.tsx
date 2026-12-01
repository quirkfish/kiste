import { PROJECT_COLORS, type ProjectColor } from "@kiste/core";
import { useTranslation } from "react-i18next";
import { Crate } from "@/components/crate";
import { SegmentedControl } from "@/components/ui/segmented-control";

/**
 * A project's colour (ADR 0029, section 3): the palette's ten crates as toggles (radio group named `label`). Every crate
 * carries its colour's name for screen readers and as tooltip; the selected one's name is shown as text next to it, so
 * the choice never depends on colour alone. The arrow keys select immediately; saving happens with the form.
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
      // `relative` so the invisible (absolute) name stays inside the crate and does not widen the row.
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
