/**
 * Shape of one `<item>` in the public startup.jobs RSS feed
 * (https://startup.jobs/feeds/jobs) — the site's own homepage links to
 * this as its syndication feed. There is no JSON API; `/api/jobs` and
 * `/feed.json` (the previous guesses here) don't exist (404).
 *
 * `title` is always "{Job Title} at {Company Name}" — split on " at ".
 * `description` is a short snippet followed by a blank line and a
 * location string — the feed has no separate location field.
 */
export interface StartupJobsRssItem {
  title: string;
  link: string;
  guid: string;
  pubDate: string;
  description?: string;
  categories: string[];
}
