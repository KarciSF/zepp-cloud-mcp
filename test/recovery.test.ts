import { describe, expect, it } from "vitest";
import v2Fixture from "./fixtures/events-v2.json";
import userFixture from "./fixtures/events-user.json";
import { createServices } from "../src/services";
import { parseDateRange } from "../src/time";
import { normalizeReviewedMetric } from "../src/zepp/events";

describe("reviewed recovery normalizers", () => {
  it("normalizes HRV/RMSSD/readiness/respiration without fabricating values", () => {
    expect(normalizeReviewedMetric("hrv", v2Fixture, "Asia/Jakarta").some(p => p.metric === "hrv")).toBe(true);
    expect(normalizeReviewedMetric("hrv_rmssd", v2Fixture, "Asia/Jakarta").map(p => p.value)).toEqual([38, 40]);
    expect(normalizeReviewedMetric("readiness", v2Fixture, "Asia/Jakarta")[0]?.value).toBe(82);
    expect(normalizeReviewedMetric("respiratory_rate", v2Fixture, "Asia/Jakarta")[0]?.value).toBe(15.5);
  });

  it("keeps ordinary SpO2 separate from ODI/OSA", () => {
    const points = normalizeReviewedMetric("blood_oxygen", userFixture, "Asia/Jakarta");
    expect(points.filter(p => p.metric === "spo2").map(p => p.value)).toEqual([97, 96]);
  });

  it("normalizes all-day stress and PAI daily scores", () => {
    expect(normalizeReviewedMetric("all_day_stress", userFixture, "Asia/Jakarta")[0]?.value).toBe(31);
    expect(normalizeReviewedMetric("pai", userFixture, "Asia/Jakarta")[0]?.value).toBe(18);
  });
});

describe("get_recovery nightly HRV", () => {
  const TZ = "Asia/Jakarta";
  const at = (iso: string) => Date.parse(iso);
  const samples = (start: string, values: Array<[string, number]>) => ({
    timestamp: at(start), deviceId: "synthetic",
    value: JSON.stringify({ startTime: at(start), samples: values.map(([time, rmssd]) => ({ s: at(time) - at(start), rmssd, sdnn: rmssd + 10 })) })
  });
  const hrvItems = [
    samples("2026-10-14T23:00:00+07:00", [["2026-10-14T23:30:00+07:00", 60], ["2026-10-15T02:00:00+07:00", 80]]),
    // Next night starts before midnight. Its first reading used to be reported as the HRV of 15 Oct.
    samples("2026-10-15T23:00:00+07:00", [["2026-10-15T23:59:00+07:00", 20], ["2026-10-16T03:00:00+07:00", 40]])
  ];
  const readiness = (iso: string, value: Record<string, number>) => ({ timestamp: at(iso), value: JSON.stringify({ timestamp: at(iso), timestampUpdate: at(iso), ...value }) });
  const readinessItems = [
    readiness("2026-10-15T06:00:00+07:00", { rdnsScore: 88, sleepHRV: 71, hrvBaseline: 66, sleepRHR: 50 }),
    readiness("2026-10-16T06:00:00+07:00", { rdnsScore: 70, sleepHRV: 255, hrvBaseline: 255, sleepRHR: 255 })
  ];
  const config = { ZEPP_APP_TOKEN: "synthetic-token", ZEPP_USER_ID: "42", ZEPP_REGION_HOST: "https://api-mifit-us3.zepp.com", USER_TIMEZONE: TZ } as Parameters<typeof createServices>[0];

  it("averages the night under the wake-up date and passes on Zepp's own overnight figures", async () => {
    const services = createServices(config, async input => {
      const url = decodeURIComponent(new Request(input).url);
      const items = /HRVRMSSD|hrv_sdnn/.test(url) ? hrvItems : /readiness/.test(url) ? readinessItems : [];
      return Response.json({ items });
    }, { windowDelayMs: 0 });
    const result = await services.getRecovery(parseDateRange("2026-10-15", "2026-10-16", TZ));
    expect(result.data).toEqual([
      expect.objectContaining({ date: "2026-10-15", hrv_rmssd_ms: 70, hrv_sdnn_ms: 80, sleep_hrv_ms: 71, hrv_baseline_ms: 66, sleep_rhr_bpm: 50, readiness_score: 88 }),
      expect.objectContaining({ date: "2026-10-16", hrv_rmssd_ms: 30, hrv_sdnn_ms: 40, readiness_score: 70 })
    ]);
    expect(result.data?.[1]).not.toHaveProperty("sleep_hrv_ms");
  });
});
