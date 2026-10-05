import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import * as api from "../api/client";
import { todayStr, yearOf } from "../lib/date";
import {
  dailyQuoteIndex,
  greetingSlot,
  loadQuotes,
  quoteMarkdown,
  randomQuoteIndex,
  type QuoteLanguage,
} from "../lib/quotes";

/** Re-checks the clock this often so a Dashboard left open (the app lives in
 * the tray) moves from "Good morning" to "Good afternoon", and to the next
 * day's quote, without a remount. */
const CLOCK_TICK_MS = 60_000;

/**
 * The line under the Dashboard header (milestone 36): either a time-of-day
 * greeting or a quote, picked at random each time the Dashboard mounts. The
 * quote is the same all day (a hash of the date) unless the user clicks
 * Refresh, whose pick is remembered for the rest of the day as an app-wide
 * preference. Quotes come from the bundled dataset for the UI language.
 */
export default function DashboardGreeting() {
  const { t, i18n } = useTranslation();
  const language: QuoteLanguage = i18n.language === "vi" ? "vi" : "en";
  const queryClient = useQueryClient();

  const [mode] = useState<"greeting" | "quote">(() =>
    Math.random() < 0.5 ? "greeting" : "quote",
  );
  // Fixed per mount so the wording doesn't change on every re-render; only
  // the time-of-day slot it indexes into moves.
  const [variantSeed] = useState(() => Math.random());
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => window.clearInterval(id);
  }, []);
  const today = todayStr();
  const year = yearOf(today);

  const quotesQuery = useQuery({
    queryKey: ["quotes", language],
    queryFn: () => loadQuotes(language),
    staleTime: Infinity,
    enabled: mode === "quote",
  });
  const pickQuery = useQuery({
    queryKey: ["dailyQuotePreference"],
    queryFn: api.getDailyQuotePreference,
    enabled: mode === "quote",
  });
  const journalQuery = useQuery({
    queryKey: ["journalEntry", today],
    queryFn: () => api.getJournalEntry(year, today),
    enabled: mode === "quote",
  });

  const refreshMutation = useMutation({
    mutationFn: api.setDailyQuotePreference,
    onMutate: (pick) => {
      queryClient.setQueryData(["dailyQuotePreference"], { pick });
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["dailyQuotePreference"] }),
  });

  const saveMutation = useMutation({
    mutationFn: (text: string) => api.appendToJournal(year, today, text),
    onSuccess: (result) => {
      queryClient.setQueryData(["journalEntry", today], result);
      queryClient.invalidateQueries({ queryKey: ["journalYear", year] });
      queryClient.invalidateQueries({ queryKey: ["calendar"] });
    },
  });

  const quotes = quotesQuery.data ?? [];
  const showQuote = mode === "quote" && quotes.length > 0 && !pickQuery.isLoading;

  if (!showQuote) {
    // Also the fallback while the quote list loads or if it fails to.
    if (mode === "quote" && !quotesQuery.isError && !pickQuery.isError) {
      return <div className="dashboard-greeting dashboard-greeting-pending" />;
    }
    const slot = greetingSlot(now.getHours());
    const variants = t(`dashboard.greeting.${slot}`, {
      returnObjects: true,
    }) as string[];
    const text = variants[Math.floor(variantSeed * variants.length)];
    return (
      <div className="dashboard-greeting">
        <p className="dashboard-greeting-text">{text}</p>
      </div>
    );
  }

  const pick = pickQuery.data?.pick;
  const index =
    pick &&
    pick.date === today &&
    pick.language === language &&
    pick.index < quotes.length
      ? pick.index
      : dailyQuoteIndex(today, quotes.length);
  const quote = quotes[index];
  const markdown = quoteMarkdown(quote);
  const saved = journalQuery.data?.entry.body.includes(markdown) ?? false;

  return (
    <figure className="dashboard-greeting dashboard-quote">
      <div className="dashboard-quote-body">
        <blockquote className="dashboard-quote-text">{quote.quote}</blockquote>
        {quote.author && (
          <figcaption className="dashboard-quote-author">
            — {quote.author}
          </figcaption>
        )}
      </div>
      <div className="dashboard-quote-actions">
        <button
          type="button"
          className="quote-action-btn"
          title={t("dashboard.quote.refresh")}
          aria-label={t("dashboard.quote.refresh")}
          onClick={() => {
            saveMutation.reset();
            refreshMutation.mutate({
              date: today,
              language,
              index: randomQuoteIndex(quotes.length, index),
            });
          }}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M21 12a9 9 0 0 1-15.36 6.36L3 16" />
            <path d="M3 21v-5h5" />
            <path d="M3 12a9 9 0 0 1 15.36-6.36L21 8" />
            <path d="M21 3v5h-5" />
          </svg>
        </button>
        <button
          type="button"
          className={`quote-action-btn${saved ? " quote-action-btn-done" : ""}`}
          title={
            saveMutation.isError
              ? t("dashboard.quote.saveFailed", {
                  message: (saveMutation.error as Error).message,
                })
              : saved
                ? t("dashboard.quote.savedToJournal")
                : t("dashboard.quote.saveToJournal")
          }
          aria-label={
            saved
              ? t("dashboard.quote.savedToJournal")
              : t("dashboard.quote.saveToJournal")
          }
          disabled={saved || saveMutation.isPending || journalQuery.isLoading}
          onClick={() => saveMutation.mutate(markdown)}
        >
          {saved ? (
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
              <path d="m9 10 2 2 4-4" />
            </svg>
          ) : (
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
              <path d="M12 7v6" />
              <path d="M9 10h6" />
            </svg>
          )}
        </button>
      </div>
    </figure>
  );
}
