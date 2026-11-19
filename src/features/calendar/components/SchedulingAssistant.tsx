// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, CircularProgress, Tooltip, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Recipient, ScheduleInformation } from "microsoft-graph";
import { getCalendarView, getSchedule } from "../../../api/calendar";
import { useTypeSelector } from "../../../store";
import { browserTimeZone, dayjs, Dayjs, graphEventRange } from "../dates";
import { AVAILABILITY_INTERVAL, availabilityFromEvents, availabilityRanges, availabilitySelection, availabilityWindow, scheduleAddresses, timePattern } from "../eventUtils";
import PersonAvatar from "../../../components/common/PersonAvatar";

type SchedulingAssistantProps = {
  attendees: Recipient[];
  ownAddress?: string;
  start: Dayjs;
  end: Dayjs;
  // A click on the grid picks the start
  onSelect?: (start: Dayjs) => void;
};

const INTERVAL = AVAILABILITY_INTERVAL;
const OWN = "me";
const COLORS: Record<string, string> = { "0": "transparent", "1": "#8fbcf0", "2": "#4f78c7", "3": "#8e2a9b", "4": "#9aa4b2" };
// Tentative is hatched so it does not rely on color alone
const PATTERNS: Record<string, string> = { "1": "repeating-linear-gradient(45deg, transparent 0 3px, rgba(0,0,0,0.35) 3px 5px)", "4": "repeating-linear-gradient(90deg, transparent 0 3px, rgba(255,255,255,0.6) 3px 5px)" };
const slotSx = (code: string) => ({ bgcolor: COLORS[code] || COLORS["4"], backgroundImage: PATTERNS[code] || "none" });
// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Free")
// t("Tentative")
// t("Busy")
// t("Out of office")
// t("Working elsewhere")
// t("Unknown")
const LABELS: Record<string, string> = { "0": "Free", "1": "Tentative", "2": "Busy", "3": "Out of office", "4": "Working elsewhere" };

// Personal mailboxes cannot look up other people, asking again would only fail again
let lookupUnsupported = false;

const SchedulingAssistant = ({ attendees, ownAddress, start, end, onSelect }: SchedulingAssistantProps) => {
  const { t } = useTranslation();
  const prefs = useTypeSelector(state => state.calendar.prefs);
  const timeFormat = timePattern(useTypeSelector(state => state.settings.mailboxSettings.timeFormat));
  const [schedules, setSchedules] = useState<ScheduleInformation[]>([]);
  const [loading, setLoading] = useState(false);
  // Only the own calendar could be read
  const [ownOnly, setOwnOnly] = useState(lookupUnsupported);
  const [failed, setFailed] = useState(false);
  const own = ownAddress?.trim().toLowerCase() || OWN;
  const addresses = scheduleAddresses(ownAddress, attendees);
  const grid = availabilityWindow(start, end, prefs.workDayStart, prefs.workDayEnd);
  const { from, slots } = grid;
  const windowEnd = from.add(slots * INTERVAL, "minute");

  useEffect(() => {
    let cancelled = false;
    const ownSchedule = async (): Promise<ScheduleInformation[]> => {
      const events = await getCalendarView(undefined, from.toISOString(), windowEnd.toISOString(), browserTimeZone());
      const ranges = events.map(e => ({ ...graphEventRange(e), showAs: e.showAs, isCancelled: e.isCancelled }));
      return [{ scheduleId: own, availabilityView: availabilityFromEvents(ranges, { from, slots }) }];
    };
    const load = async () => {
      if (!lookupUnsupported && addresses.length) {
        try {
          const result = await getSchedule(addresses, from.format("YYYY-MM-DDTHH:mm:ss"), windowEnd.format("YYYY-MM-DDTHH:mm:ss"), browserTimeZone(), INTERVAL);
          if (!cancelled) {
            setSchedules(result);
            setOwnOnly(false);
            setFailed(false);
          }
          return;
        } catch (err: any) {
          // Throttling and outages pass, a refusal does not
          if (err?.status >= 400 && err.status < 500 && err.status !== 429) lookupUnsupported = true;
        }
      }
      try {
        const result = await ownSchedule();
        if (cancelled) return;
        setSchedules(result);
        setOwnOnly(true);
        setFailed(false);
      } catch {
        if (cancelled) return;
        setSchedules([]);
        setFailed(true);
      }
    };
    setLoading(true);
    load().finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [addresses.join(","), from.valueOf(), slots]);

  const selection = availabilitySelection(grid, start, end);
  // Locale-aware short hour labels
  const hourFormat = /a/i.test(timeFormat === "LT" ? dayjs.localeData().longDateFormat("LT") : timeFormat) ? "h A" : "H";
  const slotStart = (i: number) => from.add(i * INTERVAL, "minute");
  const slotTime = (i: number) => slotStart(i).format(timeFormat);
  const describe = (view: string) => {
    const ranges = availabilityRanges(view.slice(0, slots));
    if (!view) return t("No information");
    if (!ranges.length) return t("Free");
    return ranges.map(r => `${t(LABELS[r.code] || "Unknown")} ${slotTime(r.from)} – ${slotTime(r.to)}`).join(", ");
  };
  // Without the lookup there is nothing to show for other people
  const rows = ownOnly ? [own] : addresses;
  // Labels every hour, every second one when the day gets long
  const labelStep = slots > 28 ? 4 : 2;

  return (
    <Box sx={{ mt: 2 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1 }}>
        <Typography variant="subtitle2">{t("Availability")} · {start.format("dddd, LL")}</Typography>
        {loading && <CircularProgress size={14} />}
      </Box>
      {failed && <Typography variant="caption" color="error" role="alert" sx={{ display: "block", mb: 1 }}>{t("The availability could not be loaded.")}</Typography>}
      {ownOnly && !failed && (
        <Typography variant="caption" color="text.secondary" role="status" sx={{ display: "block", mb: 1 }}>
          {t("The availability of other people cannot be looked up with this account. Only your own calendar is shown.")}
        </Typography>
      )}
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, mb: 1 }}>
        {["1", "2", "3", "4"].map(code => (
          <Box key={code} sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
            <Box sx={{ width: 14, height: 10, border: 1, borderColor: "divider", ...slotSx(code) }} />
            <Typography variant="caption" color="text.secondary">{t(LABELS[code])}</Typography>
          </Box>
        ))}
      </Box>
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "96px 1fr", sm: "160px 1fr" }, rowGap: 0.5, alignItems: "center" }}>
        <Box />
        <Box sx={{ display: "flex", position: "relative", height: 16 }}>
          {Array.from({ length: slots }).map((_, i) => i % labelStep === 0 && (
            <Typography key={i} variant="caption" sx={{ position: "absolute", left: `${(i / slots) * 100}%`, fontSize: 10, color: "text.secondary" }}>
              {slotStart(i).format(hourFormat)}
            </Typography>
          ))}
        </Box>
        {rows.map(address => {
          const info = schedules.find(s => s.scheduleId?.toLowerCase() === address);
          const view = info?.availabilityView || "";
          const isOwn = address === own;
          const name = isOwn ? t("You") : attendees.find(a => a.emailAddress?.address?.trim().toLowerCase() === address)?.emailAddress?.name || address;
          return [
            <Box key={address + "-n"} sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
              <PersonAvatar name={name} email={isOwn ? ownAddress || "" : address} size={24} />
              <Typography variant="body2" noWrap>{name}</Typography>
            </Box>,
            <Box key={address + "-v"} role="img" aria-label={`${name}: ${loading && !info ? t("Loading") : describe(view)}`} sx={{ position: "relative", display: "flex", height: 22, border: 1, borderColor: "divider", borderRadius: 0.5, overflow: "hidden" }}>
              {Array.from({ length: slots }).map((_, i) => {
                const code = view[i] || "0";
                return (
                  <Tooltip key={i} title={`${slotTime(i)} – ${t(LABELS[code] || "Unknown")}`}>
                    <Box
                      onClick={onSelect ? () => onSelect(slotStart(i)) : undefined}
                      sx={{ flex: 1, ...slotSx(code), borderRight: i % 2 === 1 ? 1 : 0, borderColor: "divider", cursor: onSelect ? "pointer" : "default" }}
                    />
                  </Tooltip>
                );
              })}
              {!info && !loading && <Typography variant="caption" sx={{ position: "absolute", left: 4, top: 2, color: "text.secondary", pointerEvents: "none" }}>{t("No information")}</Typography>}
              {selection.to > selection.from && (
                <Box sx={{ position: "absolute", top: 0, bottom: 0, left: `${(selection.from / slots) * 100}%`, width: `${((selection.to - selection.from) / slots) * 100}%`, border: 2, borderColor: "primary.main", bgcolor: "rgba(29,75,153,0.12)", pointerEvents: "none" }} />
              )}
            </Box>,
          ];
        })}
      </Box>
    </Box>
  );
};

export default SchedulingAssistant;
