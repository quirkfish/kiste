import { normalizeTag } from "@kiste/core";
import { type Asset, unwrap } from "@quirkfish/kiste-api";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, TAGS_KEY, tagSuggestionsQuery } from "@/api";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { FormError } from "@/components/form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCan } from "@/lib/can";
import { useDebounced } from "@/lib/hooks";

/**
 * Tags of the asset: remove with ✕, add with suggestions from existing tags. Without write access in the project (editor
 * and up) only the list, without ✕ and without input; then nothing if there are no tags.
 */
export function AssetTags({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const update = useAssetUpdate();
  const listId = useId();
  const editable = useCan(asset.projectSlug, "write");
  const [draft, setDraft] = useState("");
  const [touched, setTouched] = useState(false);
  const [invalid, setInvalid] = useState(false);

  // Suggestions only once the field is used, and not on every keystroke.
  const prefix = useDebounced(draft.trim().toLowerCase());
  const suggestions = useQuery({
    ...tagSuggestionsQuery(prefix),
    enabled: touched,
    placeholderData: keepPreviousData,
  });

  const save = useMutation({
    mutationFn: async (tags: string[]) =>
      unwrap(
        await client.api.PUT("/assets/{id}/tags", {
          params: { path: { id: asset.id } },
          body: { tags },
        }),
      ),
    onSuccess: async (saved) => {
      await Promise.all([update(saved), queryClient.invalidateQueries({ queryKey: TAGS_KEY })]);
    },
  });

  function add() {
    let name: string;
    try {
      name = normalizeTag(draft);
    } catch {
      setInvalid(true);
      return;
    }
    // The field clears only after saving, so input is not lost on an error.
    if (asset.tags.includes(name)) setDraft("");
    else save.mutate([...asset.tags, name], { onSuccess: () => setDraft("") });
  }

  if (!editable && asset.tags.length === 0) return null;
  return (
    <div className="grid gap-2 max-lg:gap-4">
      {asset.tags.length > 0 && (
        // On phones "Remove tag" is 44 px (ADR 0015) and sticks out above and below the badge; the line spacing keeps
        // the touch areas of two rows apart.
        <ul className="flex flex-wrap gap-1 max-lg:gap-y-5" aria-label={t("assets.tags")}>
          {asset.tags.map((tag) => (
            <li key={tag}>
              <Badge className={editable ? "gap-1 pr-0.5 font-mono" : "font-mono"}>
                {tag}
                {editable && (
                  <button
                    type="button"
                    aria-label={t("assetDetail.tags.remove", { tag })}
                    disabled={save.isPending}
                    onClick={() => save.mutate(asset.tags.filter((existing) => existing !== tag))}
                    className="grid size-4 place-items-center rounded-sm outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 max-lg:-my-3 max-lg:size-11"
                  >
                    <XIcon className="size-3" aria-hidden />
                  </button>
                )}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <form
          className="flex max-w-sm gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Input
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setInvalid(false);
            }}
            onFocus={() => setTouched(true)}
            list={listId}
            aria-label={t("assetDetail.tags.add")}
            placeholder={t("assetDetail.tags.placeholder")}
            aria-invalid={invalid}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          <datalist id={listId}>
            {suggestions.data
              ?.filter((tag) => !asset.tags.includes(tag.name))
              .map((tag) => (
                <option
                  key={tag.name}
                  value={tag.name}
                  label={t("assets.filters.tagCount", { count: tag.count })}
                />
              ))}
          </datalist>
          <Button type="submit" variant="outline" disabled={save.isPending || !draft.trim()}>
            <PlusIcon />
            {t("assetDetail.tags.addButton")}
          </Button>
        </form>
      )}
      {invalid && (
        <p role="alert" className="text-destructive text-sm">
          {t("assetDetail.tags.invalid")}
        </p>
      )}
      <FormError error={save.error} scope="assetDetail" />
    </div>
  );
}
