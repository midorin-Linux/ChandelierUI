import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react"

export type Theme = "system" | "light" | "dark"

/**
 * One list for the settings page and the app menu, so both read the same.
 * Labels are `common:theme.*`.
 */
export const themeOptions = [
  { value: "system", icon: MonitorIcon },
  { value: "light", icon: SunIcon },
  { value: "dark", icon: MoonIcon },
] as const satisfies readonly { value: Theme; icon: unknown }[]

export const isTheme = (value: unknown): value is Theme =>
  themeOptions.some((option) => option.value === value)

export type BaseColor = "simple" | "olive"

/** Labels are `common:baseColor.*`. */
export const baseColorOptions = [
  { value: "simple" },
  { value: "olive" },
] as const satisfies readonly { value: BaseColor }[]

export const isBaseColor = (value: unknown): value is BaseColor =>
  baseColorOptions.some((option) => option.value === value)
