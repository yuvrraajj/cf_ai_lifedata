# Apple Health Shortcut

Start with one Steps sample, run manually, then verify before automating. The local backend processes small batches directly in D1; no R2 or Queue setup is needed.

## 1. Prepare the backend

From the repository root run `npm run db:migrate:local`, then `npm run dev`. Keep the owner `API_TOKEN` in the gitignored `.dev.vars`; never put it in the Shortcut. For a loopback-only check use `npm run dev -- --host 127.0.0.1 --port 5173 --strictPort` and set `BASE_URL=http://127.0.0.1:5173` on the Mac. If that port is occupied, choose another port and update `BASE_URL`.

For an iPhone test, the phone needs a reachable backend URL. `localhost` on the phone is the phone, not your Mac. Use a trusted same-network local setup (only synthetic data over HTTP), or a private HTTPS tunnel you trust. A tunnel exposes your local app: authentication is still required; stop it after testing. Do not send health data or tokens over public HTTP. Network binding and tunnel setup depend on your environment and must be checked before the phone test.

The D1-only Apple Health code is deployed at `https://lifedata-api.yuvraj-bais29.workers.dev`. A no-credential POST to the Apple Health endpoint returned 401 on 2026-11-15. The previously exposed production owner token was rotated afterward. Keep production and local device tokens separate.

## 2. Issue a device token privately

On your Mac, set `BASE_URL` to the backend URL and provide `OWNER_TOKEN` privately in your terminal environment, not in chat or shell history. Run:

```sh
curl --fail-with-body -sS "$BASE_URL/v1/ingest-tokens" \
  -H "Authorization: Bearer $OWNER_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"source":"apple_health","label":"iPhone Health Shortcut"}'
```

Expected: HTTP 201 with `tokenId` and `token`. The token is shown only at creation; save the ID privately for revocation and put only the returned `ld_...` device token into the Shortcut. Use a separate local and production token. Do not share/export the Shortcut with its token included.

## 3. Build the first Shortcut

Action labels can vary with iOS version/language. Apple's API and automation guides are linked below. Exact Health detail labels and ISO 8601 availability were reported by the owner, not independently verified on a phone.

1. Create a shortcut named `Send Health Steps`.
2. Add **Find Health Samples**, choose **Steps**, and restrict Start Date to a recent date window (start with the last 24 hours). Grant the requested Health read permission. Keep the **Limit** enabled with value **1** only for the first test; turn it off when ready to collect the full window.
3. Add **Repeat with Each** over the found samples. The one-sample Limit is only for the initial test; once removed, this loop processes every sample in the selected window.
4. Inside the repeat, use **Get Details of Health Samples** on **Repeat Item** to extract Start Date, End Date and Value. Add **Format Date** separately for Start Date and End Date and choose **ISO 8601**. Do not use the displayed locale date.
5. Inside the repeat, create a **Dictionary** with the following keys. Choose the actual variables from the repeat, not literal variable names:

| Key | Dictionary value type | Value |
|---|---|---|
| `type` | Text | `Steps` |
| `startDate` | Text | Formatted Start Date |
| `endDate` | Text | Formatted End Date |
| `value` | Number | Sample Value |
| `unit` | Text | `count` |
| `source` | Text | Sample Source converted to text (optional) |
| `name` | Text | Sample Name converted to text (optional) |

6. Leave this Dictionary as the final action inside the repeat. The **Repeat Results** magic variable is the list of Dictionaries produced by each loop iteration.
7. Skip client batch-ID generation for the first sample. `batchId` is optional; the backend generates one and returns it. No **Generate UUID** action is required. For a deliberate same-batch replay test, you may instead supply a Text ID such as `health-test-001`; use a new ID whenever the sample body changes.
8. After **End Repeat**, use **Set Dictionary Value** to set `samples` to **Repeat Results** in an empty Dictionary. Use **Get Text from Input** on the resulting Dictionary. The owner reports this produces a working dynamic batch on their iPhone; behavior on other iOS versions is unverified. Check the serialized body privately: `samples` must be a JSON array of objects, not a quoted string or nested list.
9. Add **URL** with your reachable backend URL followed by `/v1/ingest/apple_health`.
10. Add **Get Contents of URL** after the repeat; choose **POST**, add headers `Authorization: Bearer <device token>` and `Content-Type: application/json`, and choose request body **File** with the serialized Dictionary text as its input. Leave out `batchId` entirely (do not send an empty string).
11. Add **Show Result** for the API response while testing. Remove it before unattended automation; do not show or log the device token or sample body.

The action order should be:

```text
Find Health Samples
Count samples
If count is greater than 0 and no more than 500
  Repeat with Each sample
    Get and format dates
    Build sample Dictionary
  End Repeat
  Set Dictionary Value (samples = Repeat Results)
  Get Text from Input (Dictionary)
  Get Contents of URL (File body = text)  <-- once, after the loop
Otherwise
  Do nothing for zero samples; shorten the query window if over 500
End If
```

Use the **Count** action on the found samples before the repeat. The endpoint accepts at most 500 samples and 1 MiB per request; do not place **Get Contents of URL** inside **Repeat with Each**, or it will send one request per sample. If a day exceeds the limit, use a shorter query window and separate scheduled runs. Keep a little overlap between windows so a missed run can be recovered; identical samples deduplicate by their event key, but changed Health samples may be recorded as new events.

For the first connectivity test, replace the Health lookup with this entirely synthetic body in the same JSON request editor:

```json
{
  "batchId": "shortcut-synthetic-001",
  "samples": [
    {
      "type": "Steps",
      "startDate": "2026-11-10T00:00:00.000Z",
      "endDate": "2026-11-10T00:01:00.000Z",
      "value": 22,
      "unit": "count",
      "source": "Synthetic"
    }
  ]
}
```

Expected first response: `status: processed`, `received: 1`, `changed: 1`, `duplicate: false`. If this synthetic event already exists from another batch, `changed: 0` is also valid. Repeating exactly this body returns `duplicate: true`; changing its content with the same batch ID returns HTTP 409.

## 4. Verify and retry safely

Use the OWNER token on the Mac to verify; the device token cannot read events:

```sh
curl --fail-with-body -sS "$BASE_URL/v1/events?source=apple_health&type=step_count&limit=5" \
  -H "Authorization: Bearer $OWNER_TOKEN"
```

Inspect real results privately, not in chat. Verify the selected sample's timestamp and value, not just the HTTP status. Then replay the exact same request and confirm no extra event appears.

For deliberate same-batch retries, supply and retain BOTH the original batch ID and original sample Dictionaries; retry that unchanged request later. When you omit `batchId`, each request gets a new server-generated ID, so it is not a same-batch retry (unchanged samples still deduplicate by their event keys, with `changed: 0` and `duplicate: false`). The first manual Shortcut does not yet persist failed requests or implement automatic retries. Never advance a saved sync window after a failed upload.

| Outcome | Action |
|---|---|
| 401 | Check the device token, `Bearer ` prefix, correct environment and revocation status; owner token cannot ingest. |
| 404 | Check the URL and that the D1-only backend version is running. |
| 409 `batch_id_reused` | Do not overwrite the old batch; new content needs a new ID. |
| 409 `batch_not_ready` | Stop retrying blindly; an old non-processed batch needs investigation. |
| 413 | Reduce payload size (hard limit 1 MiB). |
| 415 | Set Content-Type to `application/json`. |
| 422 | Check `samples` is a nonempty array, dates are ISO 8601, value is numeric, and field names match. No extra keys or HealthKit UUID field. |
| 503 / timeout | Keep the exact request for retry; a write may already have committed. |

## 5. Automate after the manual sample passes

1. Confirm the full-window shortcut reports a sensible `received` count and completes without errors. Start with one recent day; if its count exceeds 500, use shorter windows before scheduling. The owner reports dynamic batching works; unattended operation and retry behavior remain unverified.
2. Open **Shortcuts → Automation → + → Time of Day**. Pick a consistent time (for example 11:55 PM), choose **Daily**, and select **Run Immediately**. On older iOS versions, turn off **Ask Before Running** if that option appears.
3. Add **Run Shortcut** and choose `Send Health Steps`. Save the automation. Keep Health permissions enabled and test one unattended run on your phone before relying on it.
4. If one daily window contains more than 500 samples, create multiple time-of-day automations and shorten each Find Health Samples window so each batch stays under the cap. The request should still be made once after each run's repeat loop.

**UNVERIFIED:** Health reads while the phone is locked and unattended permissions; test on your device before relying on daily coverage.

## 6. Add more Health metrics

Copy your working Steps block (Find → Repeat → Dictionary → Set Dictionary Value → Get Text → Get Contents of URL) once per metric, and change the Find Health Samples type plus the `type` and `unit` Dictionary values. Each block sends its own batch.

| Find Health Samples type | `type` | `value` | `unit` (accepted) | Shown as |
|---|---|---|---|---|
| Steps | `Steps` | Value | `count` | daily total |
| Active Energy | `Active Energy` | Value | `kcal`, `Cal`, `kJ` (required) | daily total |
| Walking + Running Distance | `Walking + Running Distance` | Value | `m`, `km`, `mi` (required) | daily total |
| Heart Rate | `Heart Rate` | Value | `count/min`, `bpm` | daily avg/min/max |
| Resting Heart Rate | `Resting Heart Rate` | Value | `count/min`, `bpm` | daily avg |
| Weight | `Weight` | Value | `kg`, `lb` (required) | latest of the day |
| Sleep Analysis | `Sleep Analysis` | Value (the stage text) | omit | minutes per stage |
| Workouts | `Workout` | omit | omit | count and minutes |

- Use the exact unit text that the sample's Unit detail shows. An unrecognised unit rejects the batch with `{"error":"invalid_sample","index":N,"reason":"invalid_unit"}`; `index` is the zero-based sample position. Other reasons: `invalid_start_date`, `invalid_end_date`, `missing_end_date`, `invalid_value`, `missing_value`, `invalid_sleep_stage`, `unknown_field`.
- Sleep and workouts require both dates. Sleep stages accepted: In Bed, Awake, Asleep / Asleep Unspecified, Core / Asleep Core, Deep / Asleep Deep, REM / Asleep REM. Sleep counts on the India-time day it ends.
- For workouts, put the activity (for example Running) in `name`; duration is computed from the dates.
- **UNVERIFIED:** the exact type labels, unit strings and sleep stage text Shortcuts emits, whether Resting Heart Rate and Workouts appear in Find Health Samples on your iOS version, and whether Workouts need a separate action. Send one sample per metric first and check the Status tab.

## 7. Expand only after automation works

- Choose one authoritative Steps source where practical. iPhone and Apple Watch samples can overlap; summing both is not necessarily Apple's displayed daily total.
- Increase to small batches (for example 50 samples), never beyond 500 samples / 1 MiB. A limited query is not complete backfill: use bounded windows or chunk all results before claiming coverage.
- Re-query an overlapping recent window to capture delayed samples. This path has no HealthKit change/deletion feed, raw archive or large XML backfill. Identical samples can collide under fallback IDs, and provider edits/deletions are not reliably reconciled.

Revoke a lost/shared device token from the Mac:

```sh
curl --fail-with-body -sS -X DELETE "$BASE_URL/v1/ingest-tokens/$TOKEN_ID" \
  -H "Authorization: Bearer $OWNER_TOKEN"
```

## References

- [Apple: Request your first API](https://support.apple.com/guide/shortcuts/request-your-first-api-apd58d46713f/ios)
- [Apple: JSON in Shortcuts](https://support.apple.com/guide/shortcuts/intro-to-using-json-apd0f2e057df/ios)
- [Apple: Format Date timestamps](https://support.apple.com/guide/shortcuts/format-date-timestamps-apdfb33b0e17/ios)
- [Apple: Create a personal automation](https://support.apple.com/guide/shortcuts/create-a-new-personal-automation-apdfbdbd7123/ios)