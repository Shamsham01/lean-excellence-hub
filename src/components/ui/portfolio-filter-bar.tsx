"use client";

import { useRouter } from "next/navigation";

import { AppLink } from "@/components/ui/app-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  buildFilterQuery,
  clearFilterHref,
  filterHref,
  isActiveFilterValue,
  type FilterValues,
} from "@/lib/filters/portfolio-filters";
import { cn } from "@/lib/utils";

type FieldBase = {
  name: string;
  testId?: string;
};

export type FilterBarField =
  | (FieldBase & {
      type: "search";
      label?: string;
      placeholder?: string;
    })
  | (FieldBase & {
      type: "select";
      label: string;
      options: ReadonlyArray<{ value: string; label: string }>;
      emptyLabel?: string;
      /**
       * Value used when the URL has none (e.g. a default sort). When set, no
       * empty option is rendered and this value is left out of the URL.
       */
      defaultValue?: string;
    })
  | (FieldBase & { type: "checkbox"; label: string });

export type PortfolioFilterBarProps = {
  /** Pathname the filters apply to, e.g. `/platform/projects`. */
  action: string;
  fields: FilterBarField[];
  /** Current values read from the URL. */
  values: FilterValues;
  /** Non-filter params kept on apply and clear (e.g. analytics `range`). */
  preserve?: FilterValues;
  /** Order of filter params in the URL. Defaults to field order. */
  queryOrder?: string[];
  clearHref?: string;
  submitLabel?: string;
  className?: string;
  testId?: string;
  /** Test id for the Apply button. */
  submitTestId?: string;
  /** Test id for the Clear filters link. Defaults to `${testId}-clear`. */
  clearTestId?: string;
};

// 44px touch target on small screens, compact 36px from desktop widths.
const controlClass = "min-h-11 lg:min-h-9";

export function PortfolioFilterBar({
  action,
  fields,
  values,
  preserve = {},
  queryOrder,
  clearHref,
  submitLabel = "Apply",
  className,
  testId,
  submitTestId,
  clearTestId,
}: PortfolioFilterBarProps) {
  const router = useRouter();
  const order = queryOrder ?? fields.map((field) => field.name);

  // A select left on its default value is not a filter and stays out of the URL.
  function withoutDefaults(source: FilterValues): FilterValues {
    const next: FilterValues = { ...source };
    for (const field of fields) {
      if (
        field.type === "select" &&
        field.defaultValue !== undefined &&
        next[field.name] === field.defaultValue
      ) {
        next[field.name] = "";
      }
    }
    return next;
  }

  const activeValues = withoutDefaults(values);
  const hasActiveFilter = fields.some((field) =>
    isActiveFilterValue(activeValues[field.name]),
  );

  function orderedValues(source: FilterValues): FilterValues {
    const cleaned = withoutDefaults(source);
    const next: FilterValues = {};
    for (const name of order) next[name] = cleaned[name];
    for (const field of fields) {
      if (!(field.name in next)) next[field.name] = cleaned[field.name];
    }
    return { ...next, ...preserve };
  }

  function applyFilters(formData: FormData) {
    const next: FilterValues = {};
    for (const field of fields) {
      if (field.type === "checkbox") {
        next[field.name] = formData.get(field.name) !== null;
      } else {
        next[field.name] = formData.get(field.name)?.toString() ?? "";
      }
    }
    router.push(filterHref(action, orderedValues(next)));
  }

  return (
    <form
      // Re-mount when the URL filters change so uncontrolled defaults follow.
      key={buildFilterQuery(orderedValues(values))}
      role="search"
      data-testid={testId}
      onSubmit={(event) => {
        event.preventDefault();
        applyFilters(new FormData(event.currentTarget));
      }}
      className={cn(
        "flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:flex-wrap sm:items-end",
        className,
      )}
    >
      {fields.map((field) => {
        const value = values[field.name];
        if (field.type === "checkbox") {
          return (
            <label
              key={field.name}
              className={cn("flex items-center gap-2 text-sm", controlClass)}
            >
              <input
                type="checkbox"
                name={field.name}
                defaultChecked={value === true}
                data-testid={field.testId}
                className="size-4"
              />
              <span>{field.label}</span>
            </label>
          );
        }
        if (field.type === "select") {
          return (
            <label
              key={field.name}
              className="flex flex-col gap-1 text-sm sm:w-40"
            >
              <span className="text-muted-foreground">{field.label}</span>
              <Select
                name={field.name}
                defaultValue={
                  typeof value === "string" && value
                    ? value
                    : (field.defaultValue ?? "")
                }
                className={controlClass}
                data-testid={field.testId}
              >
                {field.defaultValue === undefined ? (
                  <option value="">{field.emptyLabel ?? "All"}</option>
                ) : null}
                {field.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </label>
          );
        }
        return (
          <label
            key={field.name}
            className="flex min-w-0 flex-1 flex-col gap-1 text-sm sm:min-w-[200px]"
          >
            <span className="text-muted-foreground">
              {field.label ?? "Search"}
            </span>
            <Input
              name={field.name}
              defaultValue={typeof value === "string" ? value : ""}
              placeholder={field.placeholder}
              className={controlClass}
              data-testid={field.testId}
            />
          </label>
        );
      })}
      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="outline"
          className={controlClass}
          data-testid={submitTestId}
        >
          {submitLabel}
        </Button>
        {hasActiveFilter ? (
          <AppLink
            href={clearHref ?? clearFilterHref(action, preserve)}
            className={cn(
              "inline-flex items-center text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground",
              controlClass,
            )}
            data-testid={
              clearTestId ?? (testId ? `${testId}-clear` : undefined)
            }
          >
            Clear filters
          </AppLink>
        ) : null}
      </div>
    </form>
  );
}
