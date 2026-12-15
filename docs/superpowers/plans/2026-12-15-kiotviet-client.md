# `@hl/kiotviet` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Xây package TypeScript `@hl/kiotviet`: client KiotViet Public API để đẩy **đơn đặt hàng** (không tạo hoá đơn), tra/tạo khách hàng kèm thông tin xuất HĐĐT, đọc trạng thái hoá đơn của một đơn, và đồng bộ danh mục (sản phẩm, chi nhánh, nhân viên, kênh bán, tài khoản ngân hàng) vào Postgres qua interface `KiotVietStore`.

**Architecture:**
- **Các lớp tách rời:**
  1. `auth` — lấy token `client_credentials`, cache, single-flight, làm mới.
  2. `http` — header `Retailer`/`Authorization`, timeout, thử lại GET, không thử lại ghi (`uncertain`), 401 → làm mới token một lần, giới hạn GET theo giờ, chặn ghi vào endpoint hoá đơn/thanh toán.
  3. `normalize/*` — hàm thuần, thô → kiểu đã chuẩn hoá.
  4. `client` — các hàm công khai (đọc, khách hàng, đơn). Trả kiểu đã chuẩn hoá.
  5. `store` — interface `KiotVietStore`, bản trong bộ nhớ và bản Postgres (`./postgres`).
- **Một hàm điều phối:** `syncRetailer` (backfill, đối soát, quét toàn bộ dùng chung).

**Tech Stack:** TypeScript strict, ESM, Node ≥ 22 (`fetch`, `AbortSignal.timeout`, `node:crypto`); `tsc`, `vitest`, `tsx` (chỉ cho script); `pg` chỉ là dev dependency.

**Spec:** `docs/superpowers/specs/2026-12-15-kiotviet-client-design.md`. Đọc spec trước khi làm task bất kỳ. `§x.y` là mục của spec. Package mẫu để chép khung và cách viết: `/Users/tho.le/Projects/packages/pancake` (cùng kiến trúc store/sync/postgres) và `/Users/tho.le/Projects/packages/viettelpost`. Không đọc file `.env*` của các repo đó.

## Global Constraints

- **Runtime/build:** Node ≥ 22, `"type": "module"`, TS `strict`, `noUncheckedIndexedAccess`. Build ESM + `.d.ts` ra `dist/`. `exports`: `"."` và `"./postgres"`. Tên `@hl/kiotviet`, `private: true`.
- **Phụ thuộc:** không có dependency runtime. Dev deps: `typescript@^7.0.2`, `vitest@^4.1.12`, `tsx@^4.23.15`, `@types/node@^22`, `pg@^8.23.1`, `@types/pg@^8.23.1`. `src/postgres/*` chỉ `import type` từ `pg`.
- **Gọi API:**
  - Base URL mặc định `https://public.kiotapi.com`. Token URL mặc định `https://id.kiotviet.vn/connect/token`, form body `scopes=PublicApi.Access&grant_type=client_credentials&client_id=…&client_secret=…`.
  - Mọi request API: header `Retailer: <retailer>`, `Authorization: Bearer <token>`; có body thì `Content-Type: application/json`.
  - Token làm mới khi còn < 10 phút (`600_000` ms). `expires_in` tính từ lúc nhận response.
  - `timeoutMs` mặc định `30000`; `maxRetries` mặc định `4`, **chỉ GET**, khi `429`/`5xx`/lỗi mạng/timeout. Chờ `Retry-After` (giây, tối đa 60 s), nếu không có thì `1000·2^n` ms + jitter 0–250 ms.
  - **Ghi (`POST`/`PUT`/`DELETE`) không bao giờ tự gửi lại**, trừ đúng một lần sau `401` (token mới). Timeout/lỗi mạng/`5xx` của ghi → `kind: 'uncertain'`.
  - Giới hạn GET phía client: `getRateLimit.perHour` mặc định `3000`, cửa sổ trượt 3 600 000 ms; hết hạn mức thì chờ, không ném.
  - `pageSize` mặc định `100` cho mọi `iterate*`.
  - **Không bao giờ ghi vào** `/invoices`, `/payments`, `/einvoices` (chặn ở lớp `http`, `kind: 'config'`). `createOrder` gửi `makeInvoice: false` tường minh.
- **Bảo mật:** `client_secret` và access token không bao giờ xuất hiện trong `message`/`endpoint`/`raw` của lỗi, log, DB, fixture. **Không** đưa dữ liệu khách thật vào repo hay hội thoại; fixture chỉ là dữ liệu giả hoặc đã qua `redact` (Task 3).
- **Quy ước dữ liệu:**
  - Tiền: số nguyên đồng, `Math.round`. Giá trị có phần lẻ khác 0 → vẫn làm tròn và phát cảnh báo `non_integer_money`.
  - Thời gian: `Date`. Chuỗi KiotViet không có hậu tố múi giờ hiểu là **UTC+7**; gửi lên (`lastModifiedFrom`, `purchaseDate`) dạng `YYYY-MM-DDTHH:mm:ss` giờ UTC+7. (Đổi theo findings nếu Task 3 cho thấy khác.)
  - SĐT: `toPhoneE164` y hệt `@hl/pancake` (`src/normalize/common.ts`); gửi lên KiotViet dạng `0xxxxxxxxx`.
  - Kiểu công khai camelCase; tên trường KiotViet chỉ nằm trong `raw`.
  - Chuẩn hoá ba cách viết `removeId`/`removeIds`/`removedIds` về `removedIds: number[]`.
- **Mã tham chiếu:** `description` của đơn = `[HL:<reference>]` hoặc `[HL:<reference>] <note>`. `reference`: 1–50 ký tự sau khi trim, không chứa `]`, không có khoảng trắng đầu/cuối.
- **Chống ghi đè bằng bản cũ:** có `modifiedAt` ở cả hai phía → ghi khi mới ≥ cũ. Thiếu ở một phía → ghi khi `contentHash` khác. Bản đang `isRemoved` mà xuất hiện lại → luôn ghi (khôi phục).
- **Đồng bộ:** `overlapMs` mặc định `600_000`; `fullScanEvery` mặc định `96`.
- **Commit:** làm trên nhánh `feat/kiotviet-client`; mỗi task một commit. Message không ghi tên AI, không `Co-Authored-By`, không link claude (CLAUDE.md của người dùng). Kiểm tra bằng `git log -1 --format=%B` sau mỗi commit.

## Review Focus

1. **Nhiều lời gọi đầu tiên chạy song song** (5 `get` cùng lúc khi chưa có token): chỉ **một** request tới token URL; token hết hạn giữa chừng thì lần làm mới cũng chỉ một request. → test ở Task 1.
2. **`POST /orders` bị timeout hoặc nhận `502`**: `fetch` chỉ được gọi **một lần**, lỗi `kind: 'uncertain'` (không phải `server`/`network`). `POST` nhận `401` → lấy token mới và gửi lại đúng một lần; `401` lần hai → `kind: 'auth'`, tổng cộng 2 request API. → test ở Task 2.
3. **SĐT khách nhiều dạng**: `findCustomers({ phone: '+84 912 345 678' })` gọi `contactNumber=0912345678` và chỉ trả khách có SĐT chuẩn hoá bằng `84912345678` (KiotViet trả thêm khách khớp một phần `0912345678x` thì phải bị lọc bỏ). SĐT không chuẩn hoá được → `kind: 'validation'`, không gọi API. → test ở Task 6.
4. **`description` lạ khi đọc ngược `reference`**: đơn không do app tạo (`"Giao giờ hành chính"`), `"[HL:]"`, `"[HL:abc"` (thiếu `]`), `" [HL:abc]"` (có khoảng trắng đầu) → `reference: null`; `"[HL:HL-1] Giao sáng"` → `reference: 'HL-1'`, `note: 'Giao sáng'`. `findOrderByReference('HL-1')` không được khớp đơn `HL-10`. → test ở Task 4 và Task 7.
5. **Quét toàn bộ sản phẩm lỗi giữa chừng** (trang 3/5 trả `500` sau khi hết lượt thử): không bản ghi nào bị `markMissingRemoved`; `cursorAt` và `runsSinceFullScan` không đổi; các trang đã ghi vẫn giữ. Quét đủ trang nhưng số bản ghi thấy được < `total` của trang đầu → cũng không đánh dấu xoá, `incomplete: true`. → test ở Task 9.

---

## Cấu trúc file

```
package.json, tsconfig.json, tsconfig.build.json, vitest.config.ts, .gitignore, README.md
src/
  index.ts               export công khai (".")
  errors.ts              KiotVietError, KiotVietErrorKind, KiotVietPayloadError, classifyHttpError, extractMessage, scrub
  auth.ts                fetchAccessToken, createTokenProvider, TokenProvider, TokenCache, CachedToken
  time.ts                parseKvTime, formatKvTime
  http.ts                createHttp, Http, Query (headers, retry, uncertain, 401, rate limit, chặn ghi)
  types.ts               kiểu chuẩn hoá, KiotVietWarning, Resource, ResourceRecord, SyncState, UpsertResult, KiotVietStore
  normalize/common.ts    toPhoneE164, toKvPhone, toDong, toNumber, contentHash, parseReference, formatDescription
  normalize/catalog.ts   normalizeProduct, normalizeBranch, normalizeUser, normalizeSaleChannel, normalizeBankAccount
  normalize/sales.ts     normalizeCustomer, normalizeOrder, normalizeInvoice, orderStage, invoiceStage
  pages.ts               fetchPage, iteratePages, RawPage
  client.ts              createKiotVietClient, KiotVietClient, KiotVietClientOptions
  customers.ts           buildCustomerBody, validateCustomerInput, CustomerInput
  orders.ts              buildOrderBody, validateOrderInput, CreateOrderInput, CreatedOrder, OrderInvoicing
  store/memory.ts        createMemoryStore
  sync.ts                syncRetailer, resetCursor, SyncReport, ResourceReport
  postgres/index.ts      export "./postgres"
  postgres/schema.ts     kiotvietSchemaSql
  postgres/store.ts      createPostgresStore, PgPoolLike
scripts/
  redact.ts              redact() cho fixture
  capture-fixtures.ts    gọi API thật (cửa hàng thử), redact, ghi fixture
test/
  helpers/fake-fetch.ts  chép từ @hl/pancake, thêm ghi lại body
  helpers/builders.ts    rawProduct/rawOrder/rawCustomer/rawInvoice giả theo cấu trúc fixture
  fixtures/              fixture đã redact (Task 3)
  *.test.ts
  postgres.int.test.ts   chỉ chạy khi có KIOTVIET_TEST_DATABASE_URL
  integration.live.test.ts  chỉ chạy khi có KIOTVIET_CLIENT_ID (chỉ đọc)
docs/kiotviet-api/       tài liệu API đã tách (Task 3)
docs/dev-findings.md     trả lời §8 (Task 3)
```

---

### Task 1: Khung package, lỗi, token

**Files:**
- Tạo: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `.gitignore`
- Tạo: `src/errors.ts`, `src/auth.ts`, `test/helpers/fake-fetch.ts`
- Test: `test/errors.test.ts`, `test/auth.test.ts`

**Interfaces:**
- Produces:
  ```ts
  type KiotVietErrorKind = 'auth'|'forbidden'|'not_found'|'bad_request'|'rate_limited'|'server'|'network'
    |'uncertain'|'conflict'|'validation'|'unsupported'|'payload'|'config'|'unknown';
  class KiotVietError extends Error {
    kind: KiotVietErrorKind; httpStatus: number|null; endpoint: string; raw: unknown; existing?: unknown;
    constructor(message: string, o: { kind: KiotVietErrorKind; httpStatus?: number|null; endpoint?: string; raw?: unknown; existing?: unknown })
  }
  class KiotVietPayloadError extends KiotVietError {}            // kind luôn 'payload'
  function classifyHttpError(httpStatus: number): KiotVietErrorKind   // 401 auth, 403 forbidden, 404 not_found, 400|422 bad_request, 429 rate_limited, 5xx server, còn lại unknown
  function extractMessage(body: unknown): string|null            // đọc message | Message | responseStatus.message | error_description | error
  function scrub(s: string, secrets: readonly string[]): string  // thay mọi secret (độ dài ≥ 4) bằng '***'
  type CachedToken = { accessToken: string; expiresAt: Date };
  interface TokenCache { get(): Promise<CachedToken|null>; set(t: CachedToken): Promise<void> }
  type TokenOptions = { clientId: string; clientSecret: string; tokenUrl?: string; timeoutMs?: number;
    fetch?: typeof fetch; now?: () => number; tokenCache?: TokenCache };
  function fetchAccessToken(o: TokenOptions): Promise<CachedToken>
  interface TokenProvider { getToken(): Promise<string>; invalidate(token: string): void; secrets(): readonly string[] }
  function createTokenProvider(o: TokenOptions): TokenProvider
  ```
- `fakeFetch(responses: FakeResponse[])` → `{ fetch, calls: { url: string; init: RequestInit; body: unknown }[] }` (`body` = JSON đã parse nếu `init.body` là chuỗi JSON, chuỗi form nếu không).

- [ ] **Bước 1: Dựng khung.** `package.json` theo mẫu `@hl/pancake` (đổi tên, mô tả "KiotViet Public API client: push orders, look up customers, sync catalog into Postgres"). `tsconfig*.json`, `vitest.config.ts` chép từ pancake. `.gitignore`: `node_modules`, `dist`, `.env*`, `captures/`, `.superpowers/`. Chạy `npm install`.
- [ ] **Bước 2: Viết test thất bại.**
  - `test/errors.test.ts`: `classifyHttpError` cho 401→`auth`, 403→`forbidden`, 404→`not_found`, 400 và 422→`bad_request`, 429→`rate_limited`, 503→`server`, 418→`unknown`. `extractMessage({ responseStatus: { message: 'x' } })` = `'x'`; `extractMessage({ Message: 'y' })` = `'y'`; `extractMessage('<html>')` = `null`. `scrub('a SECRET b', ['SECRET'])` = `'a *** b'`.
  - `test/auth.test.ts` (`now` giả, mặc định `0`):
    - `gửi form đúng` — 1 response `{ access_token: 'T1', expires_in: 86400, token_type: 'Bearer' }`; `fetchAccessToken` gọi `POST https://id.kiotviet.vn/connect/token`, header `content-type: application/x-www-form-urlencoded`, body chứa `scopes=PublicApi.Access`, `grant_type=client_credentials`, `client_id=CID`, `client_secret=CS`; trả `expiresAt = new Date(86_400_000)`.
    - `single-flight` — `Promise.all` 5 lần `getToken()` → 1 request, cả 5 trả `'T1'`.
    - `làm mới trước hạn` — `now` = `86_400_000 - 600_001` → vẫn `'T1'`, 1 request; `now` = `86_400_000 - 599_999` → request thứ 2, trả `'T2'`.
    - `invalidate` — `invalidate('T1')` rồi `getToken()` → request mới; `invalidate('OLD')` khi token hiện tại là `'T2'` → không bỏ `'T2'`.
    - `tokenCache` — cache trả token còn hạn → không gọi fetch; lấy token mới → `set` được gọi.
    - `lỗi token` — status 400 `{ error: 'invalid_client' }` → `KiotVietError` `kind: 'auth'`, `message` chứa `invalid_client`; `JSON.stringify({ m: e.message, ep: e.endpoint, raw: e.raw })` không chứa `CS`.
    - `body thiếu access_token` → `kind: 'auth'`.
- [ ] **Bước 3: Chạy** `npx vitest run`. Mong đợi: FAIL (chưa có module).
- [ ] **Bước 4: Cài đặt `src/errors.ts`, `src/auth.ts`.** Timeout bằng `AbortSignal.timeout`. Lỗi mạng khi lấy token → `kind: 'network'`. `secrets()` trả `[clientSecret, …token hiện tại và token cũ]` để lớp `http` scrub.
- [ ] **Bước 5: Chạy** `npx vitest run && npx tsc --noEmit`. Mong đợi: PASS.
- [ ] **Bước 6: Commit** `feat: scaffold package with errors and KiotViet token provider`

---

### Task 2: Thời gian và lớp HTTP

**Files:**
- Tạo: `src/time.ts`, `src/http.ts`
- Test: `test/time.test.ts`, `test/http.test.ts`

**Interfaces:**
- Consumes: `TokenProvider`, `KiotVietError`, `classifyHttpError`, `extractMessage`, `scrub` (Task 1).
- Produces:
  ```ts
  function parseKvTime(v: unknown): Date|null     // chuỗi không hậu tố → UTC+7; có 'Z' hoặc ±hh:mm → theo hậu tố; khác → null
  function formatKvTime(d: Date): string          // 'YYYY-MM-DDTHH:mm:ss' ở UTC+7
  type Query = Record<string, string|number|boolean|Date|ReadonlyArray<string|number>|undefined>;
  type RequestOptions = { timeoutMs?: number; signal?: AbortSignal };
  interface Http {
    get<T = unknown>(path: string, query?: Query, o?: RequestOptions): Promise<T>;
    post<T = unknown>(path: string, body: unknown, o?: RequestOptions): Promise<T>;
    put<T = unknown>(path: string, body: unknown, o?: RequestOptions): Promise<T>;
    delete<T = unknown>(path: string, query?: Query, o?: RequestOptions): Promise<T>;
  }
  type HttpOptions = { tokens: TokenProvider; retailer: string; baseUrl?: string; timeoutMs?: number;
    maxRetries?: number; getRateLimitPerHour?: number; fetch?: typeof fetch;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; random?: () => number; now?: () => number };
  function createHttp(o: HttpOptions): Http
  ```

- [ ] **Bước 1: Viết test thất bại.**
  - `test/time.test.ts`: `parseKvTime('2026-12-15T08:00:00')` = `2026-12-15T01:00:00.000Z`; `parseKvTime('2026-12-15T08:00:00.1234567')` = `2026-12-15T01:00:00.123Z`; `parseKvTime('2026-12-15T01:00:00Z')` giữ nguyên; `parseKvTime('')`, `parseKvTime(null)`, `parseKvTime('abc')` = `null`. `formatKvTime(new Date('2026-12-15T01:00:00Z'))` = `'2026-12-15T08:00:00'`; qua nửa đêm: `2026-12-15T20:30:00Z` → `'2026-12-16T03:30:00'`.
  - `test/http.test.ts` (token provider giả trả `'T1'` rồi `'T2'` sau `invalidate`; `sleep` giả ghi ms; `random: () => 0`):
    - `header và query` — `get('/products', { pageSize: 2, BranchIds: [1, 2], lastModifiedFrom: new Date('2026-12-15T01:00:00Z'), x: undefined })` → URL `https://public.kiotapi.com/products?…` có `pageSize=2`, `BranchIds=1`, `BranchIds=2`, `lastModifiedFrom=2026-12-15T08%3A00%3A00`, không có `x`; header `Retailer: shop1`, `Authorization: Bearer T1`.
    - `post gửi JSON` — `post('/orders', { a: 1 })` → method `POST`, `content-type: application/json`, body `{"a":1}`.
    - `thử lại GET 429 theo Retry-After` — 429 (`retry-after: 2`) rồi 200 → `sleep(2000)`, 2 request. `Retry-After: 120` → `sleep(60000)`.
    - `thử lại GET 5xx với backoff` — 500, 502, 200 → `sleep` nhận `1000`, `2000`.
    - `hết lượt thử GET` — 5 lần 503, `maxRetries: 4` → `kind: 'server'`, 5 request. Lỗi mạng (`throws: new TypeError('fetch failed')`) với `maxRetries: 0` → `kind: 'network'`.
    - `không thử lại GET 400/403/404` — 1 request mỗi trường hợp, `kind` đúng theo `classifyHttpError`, `message` = `extractMessage(body)` khi có.
    - `POST timeout → uncertain` — `throws: new DOMException('timeout', 'TimeoutError')` → `kind: 'uncertain'`, **1 request**. `POST` nhận 502 → `uncertain`, 1 request. `DELETE` nhận 500 → `uncertain`, 1 request. `POST` nhận 400 → `bad_request`, 1 request.
    - `401 làm mới token một lần` — GET: 401 rồi 200 → request 2 có `Bearer T2`, kết quả 200. POST: 401 rồi 401 → `kind: 'auth'`, tổng 2 request API.
    - `body không phải JSON` — status 502 `text: '<html>'`, GET `maxRetries: 0` → `server`, `httpStatus: 502`; status 200 `text: '<html>'` → `payload`. Status 200 body rỗng ở `delete` → trả `null`, không lỗi.
    - `chặn ghi endpoint hoá đơn` — `post('/invoices', {})`, `delete('/invoices/1')`, `post('/payments', {})`, `put('/einvoices/info', {})`, `post('/Invoices', {})` → `kind: 'config'`, **0 request**. `get('/invoices')` vẫn được.
    - `giới hạn GET theo giờ` — `getRateLimitPerHour: 2`, `now` giả cố định `0`: 3 `get` liên tiếp → lần 3 gọi `sleep(3_600_000)`. `post` không bị tính.
    - `lỗi không lộ secret` — với mọi lỗi trên: `JSON.stringify({ m: e.message, ep: e.endpoint, raw: e.raw })` không chứa `T1`, `T2` hay client secret giả `CS`.
- [ ] **Bước 2: Chạy** `npx vitest run test/time.test.ts test/http.test.ts`. Mong đợi: FAIL.
- [ ] **Bước 3: Cài đặt `src/time.ts`, `src/http.ts`.** Chặn ghi bằng regex không phân biệt hoa thường `^/(invoices|payments|einvoices)(/|$)` cho mọi method khác GET. Bộ đếm GET là mảng mốc thời gian, bỏ mốc cũ hơn 1 giờ trước mỗi lần kiểm tra. `raw` của lỗi: body đã parse, hoặc 500 ký tự đầu của text, đều qua `scrub`.
- [ ] **Bước 4: Chạy** `npx vitest run && npx tsc --noEmit`. Mong đợi: PASS.
- [ ] **Bước 5: Commit** `feat: add KiotViet HTTP layer with safe write semantics`

---

### Task 3: Tài liệu API, thu thập dữ liệu thật trên cửa hàng thử (cần người dùng tham gia)

**Files:**
- Tạo: `docs/kiotviet-api/*.md`, `scripts/redact.ts`, `scripts/capture-fixtures.ts`, `test/redact.test.ts`, `test/capture-safety.test.ts`, `docs/dev-findings.md`, `test/fixtures/*.json`

**Interfaces:**
- Consumes: `createTokenProvider`, `createHttp`, `formatKvTime` (Task 1–2).
- Produces: `redact(v: unknown): unknown`; fixture trong `test/fixtures/` (tên bên dưới); `docs/dev-findings.md`. **Task 4–9 đọc findings; chỗ nào findings khác giả định trong task thì làm theo findings và ghi chỗ lệch vào mục "Ảnh hưởng tới code".**

- [ ] **Bước 1: Tách tài liệu.** Từ trang API (URL ở đầu spec) tạo `docs/kiotviet-api/README.md` (mục lục + xác thực + phân trang + hạn mức) và một file cho mỗi mục package dùng: `products.md` (2.4), `orders.md` (2.5), `customers.md` (2.6), `branches.md`, `users.md`, `bank-accounts.md`, `sale-channels.md` (2.18), `invoices.md` (2.12, chỉ phần đọc), `settings.md` (2.22), `taxes.md` (2.27), `einvoices.md` (2.28, ghi rõ chỉ là ghi ngược). Chép nguyên văn bảng trường; **bỏ** client_id/secret mẫu trên trang.
- [ ] **Bước 2: Viết `test/redact.test.ts` rồi `scripts/redact.ts`.**
  - Redact các khoá (không phân biệt hoa thường) `customerName, soldByName, receiver, userName, givenName, contactNumber, contactNumberEInvoice, mobilePhone, phone, email, emailEInvoice, address, addressEInvoice, taxCode, organization, nameEInvoice, buyerNameEInvoice, birthDate, comments, comment, passportNumber, IdentificationNumber, bankNumberEinv, accountNumber, psidFacebook`; và khoá `name` chỉ khi object chứa nó cũng có `contactNumber` hoặc `taxCode` (tức là khách hàng — `name` của sản phẩm, chi nhánh giữ nguyên).
  - SĐT → số giả `09000000NN` cùng số gốc ra cùng số giả; email → `user<n>@example.com`; chuỗi khác → `"<redacted>"`.
  - `description` của đơn giữ nguyên nếu bắt đầu bằng `[HL:HLTEST-`, còn lại → `"<redacted>"`.
  - Khoá chứa `token`, `secret`, `authorization` → `"<redacted>"`.
  - Test: các trường trên bị thay; `id`, `code` của sản phẩm, `name` của sản phẩm, tiền, `status`, `modifiedDate` giữ nguyên; cùng SĐT ở hai chỗ ra cùng số giả.
- [ ] **Bước 3: Viết `scripts/capture-fixtures.ts`.** Đầu vào: `KIOTVIET_CLIENT_ID`, `KIOTVIET_CLIENT_SECRET`, `KIOTVIET_RETAILER`; phần ghi cần thêm `KIOTVIET_ALLOW_WRITES=1` **và** `KIOTVIET_CONFIRM_RETAILER` bằng đúng `KIOTVIET_RETAILER` (sai → dừng trước bước ghi, in lý do). Mỗi kết quả qua `redact` rồi ghi `test/fixtures/<tên>.json` kèm `_http` (status), `_query`, `_headers` (chỉ tên header response). Lỗi được ghi như kết quả, không dừng script. Script chỉ in tên file đã ghi.
  - **Chỉ đọc:** `settings.json` (`GET /settings`; nếu chưa bật đặt hàng thì in cảnh báo và bỏ phần ghi), `taxes.json`, `branches.json`, `users.json`, `sale-channels.json`, `bank-accounts.json` (pageSize 3); `products-page.json` (pageSize 3, `includeInventory=true`); `products-recent.json` (`orderBy=modifiedDate&orderDirection=Desc`, pageSize 3); `products-modified.json` (`lastModifiedFrom` = 7 ngày trước, `includeRemoveIds=true`); `product-detail.json` (`GET /products/{id}` của một sản phẩm có `masterUnitId` hoặc `masterProductId` khác null nếu có, nếu không thì sản phẩm đầu); `products-pagesize-100.json` (chỉ ghi `{ count, total, ms }`); `customers-page.json` (pageSize 3); `orders-page.json` (pageSize 10, `includeOrderDelivery=true&includePayment=true` — để thấy nhiều mã trạng thái); `invoices-page.json` (pageSize 5); `invoices-by-order.json` (nếu có hoá đơn có `orderId`: `GET /invoices?orderId=…`); `bad-token.json` (một GET với token `invalid`); `token-error.json` (lấy token với secret sai).
  - **Ghi (chỉ đơn và khách, theo §8):** dùng `ts = Date.now()`.
    1. `POST /customers` khách giả `code: HLTEST-C-<ts>`, `name: 'Khach thu HL'`, SĐT giả `0900<6 số cuối của ts>` → `customer-create.json`. Thêm một khách `type: 1` với `organization: 'Cong ty thu HL'`, `taxCode: '0000000000'`, `addressEInvoice: 'Dia chi thu'` → `customer-create-org.json`.
    2. `PUT /customers/{id}` với `emailEInvoice: 'user1@example.com'`, rồi `GET` lại → `customer-update-einvoice.json` (ghi cả hai).
    3. `GET /customers?contactNumber=` với SĐT đầy đủ, 6 số cuối, dạng `84…` → `customers-by-phone-{full,partial,84}.json`.
    4. Chọn sản phẩm rẻ nhất có `allowsSale` trong `products-page`/một trang 100. `POST /orders` với `makeInvoice: false`, `branchId` của chi nhánh đầu, `customer: { id }`, 1 dòng `quantity: 1`, `price` = `basePrice`, `description: '[HL:HLTEST-<ts>-1] thu'` → `order-create-min.json`. Các biến thể, mỗi cái một đơn `HLTEST-<ts>-n`: thiếu `branchId` → `order-error-no-branch.json`; `productId: 1` không tồn tại → `order-error-bad-product.json`; `customer: { code }` thay vì id → `order-create-customer-code.json`; dòng `discount: 1000` + đơn `discount: 2000` → `order-create-discount.json`; dòng có `OrderDetailTaxs: [{ taxId: <taxId đầu của taxes.json> }]` → `order-create-tax.json`; có `orderDelivery` (receiver/contactNumber/address giả, `price: 30000`) → `order-create-delivery.json`; `description` 300 ký tự → `order-create-longdesc.json`.
    5. Với mỗi đơn tạo được: `GET /orders/{id}` → `order-<n>-detail.json`; `GET /invoices?orderId=<id>` → `order-<n>-invoices.json`. `GET /orders?lastModifiedFrom=<lúc bắt đầu − 5 phút>` → `orders-since.json`.
    6. `DELETE /orders/{id}?IsVoidPayment=false` mỗi đơn → `order-<n>-delete.json`; với đơn 1: `DELETE` lần hai → `order-delete-again.json`, `GET` sau khi xoá → `order-after-delete.json`.
    7. Dọn dẹp: `GET /orders?lastModifiedFrom=<7 ngày trước>`, đơn nào có `description` bắt đầu `[HL:HLTEST-` mà chưa huỷ → `DELETE`; in số đơn đã dọn.
  - Script tạo `http` bằng `createHttp` của Task 2, nên mọi ghi vào `/invoices`, `/payments`, `/einvoices` đã bị chặn ở lớp dưới.
- [ ] **Bước 4: Viết `test/capture-safety.test.ts`.** Đọc nội dung `scripts/capture-fixtures.ts` dạng text, khẳng định: không khớp `/makeInvoice\s*:\s*true/`; không khớp `/\.(post|put|delete)\(\s*['"\`]\/(invoices|payments|einvoices)/i`; có chuỗi `KIOTVIET_CONFIRM_RETAILER`.
- [ ] **Bước 5: Dừng lại, nhờ người dùng chạy** trên **cửa hàng thử**. Agent không nhận secret, không đọc file gốc.
  - `KIOTVIET_CLIENT_ID=… KIOTVIET_CLIENT_SECRET=… KIOTVIET_RETAILER=… npx tsx scripts/capture-fixtures.ts` (chỉ đọc).
  - Rồi thêm `KIOTVIET_ALLOW_WRITES=1 KIOTVIET_CONFIRM_RETAILER=<tên cửa hàng thử>` chạy lại.
  - Người dùng nhìn lướt `test/fixtures/` trước khi đưa agent đọc.
- [ ] **Bước 6: Ghi `docs/dev-findings.md`.** Trả lời 12 câu §8, mỗi câu kèm fixture làm bằng chứng. Mục **"Ảnh hưởng tới code"** chốt: định dạng lỗi và cách `extractMessage` đọc; múi giờ (`parseKvTime`/`formatKvTime` có cần đổi); bảng mã trạng thái đơn → `OrderStage` và hoá đơn → `InvoiceStage`; `customer: { id }` hay `{ code }`; nghĩa `discount` dòng; có gửi `OrderDetailTaxs` không; có trường COD trên đơn không (không có → bỏ `delivery.codAmount` khỏi `CreateOrderInput`); `PUT /customers` có nhận trường HĐĐT không; `contactNumber` khớp chính xác hay một phần; giới hạn độ dài `description`; `orderBy=modifiedDate` có chạy không; `removeId` có trả về với `lastModifiedFrom` không; đơn đã xoá: `GET` trả 404 hay trạng thái huỷ.
- [ ] **Bước 7: Kiểm tra fixture sạch.** `grep -rEn '0[35789][0-9]{8}' test/fixtures | grep -v '09000000'` → không có dòng nào. `grep -rn 'access_token' test/fixtures` → không có giá trị nào khác `"<redacted>"`.
- [ ] **Bước 8: Commit** `test: add KiotViet API docs, redacted fixtures and dev findings`

---

### Task 4: Kiểu dữ liệu và chuẩn hoá

**Files:**
- Tạo: `src/types.ts`, `src/normalize/common.ts`, `src/normalize/catalog.ts`, `src/normalize/sales.ts`, `test/helpers/builders.ts`
- Test: `test/normalize-common.test.ts`, `test/normalize-catalog.test.ts`, `test/normalize-sales.test.ts`

**Interfaces:**
- Consumes: `parseKvTime` (Task 2), `KiotVietPayloadError` (Task 1), fixture + findings (Task 3).
- Produces (`src/types.ts`; các kiểu §7.6 của spec, với chỉnh sửa dưới đây):
  ```ts
  type KiotVietWarning = { code: 'non_integer_money'|'total_mismatch'|'multiple_active_invoices'|'unknown_status'; detail: string };
  type NormalizeContext = { retailer: string; warn?: (w: KiotVietWarning) => void };
  // KiotVietProduct: như §7.6, nhưng productType: 'normal'|'combo'|'service'|null (null khi API không trả `type`)
  // KiotVietBranch, KiotVietUser, KiotVietSaleChannel, KiotVietBankAccount: như §7.6 (isRemoved mặc định false khi chuẩn hoá)
  type OrderStage = 'draft'|'confirmed'|'delivering'|'completed'|'cancelled'|'unknown';
  type InvoiceStage = 'completed'|'cancelled'|'processing'|'undeliverable'|'unknown';
  type KiotVietCustomer = { retailer: string; id: number; code: string; name: string; phone: string|null; phoneE164: string|null;
    email: string|null; address: string|null; buyerType: 'individual'|'organization'|null; organization: string|null; taxCode: string|null;
    einvoice: { buyerName: string|null; address: string|null; email: string|null; phone: string|null; idNumber: string|null };
    modifiedAt: Date|null; raw: unknown };
  type KiotVietOrderItem = { productId: number; productCode: string|null; productName: string|null; quantity: number; unitPrice: number; discount: number; note: string|null };
  type KiotVietOrder = { retailer: string; id: number; code: string; reference: string|null; note: string|null;
    status: { code: number|null; name: string|null; stage: OrderStage }; branchId: number|null; customerId: number|null;
    total: number; totalPayment: number; discount: number; purchaseDate: Date|null; createdAt: Date|null; modifiedAt: Date|null;
    items: KiotVietOrderItem[]; raw: unknown };
  type KiotVietInvoice = { retailer: string; id: number; code: string; orderId: number|null;
    status: { code: number|null; name: string|null; stage: InvoiceStage }; total: number; totalPayment: number; purchaseDate: Date|null; raw: unknown };
  type Resource = 'products'|'branches'|'users'|'saleChannels'|'bankAccounts';
  type ResourceRecord = { products: KiotVietProduct; branches: KiotVietBranch; users: KiotVietUser; saleChannels: KiotVietSaleChannel; bankAccounts: KiotVietBankAccount };
  ```
  `src/normalize/common.ts`:
  ```ts
  function toPhoneE164(raw: unknown): string|null      // chép nguyên từ @hl/pancake
  function toKvPhone(e164: string): string             // '84912345678' → '0912345678'
  function toNumber(v: unknown): number|null
  function toDong(v: unknown, ctx: NormalizeContext, field: string): number   // null/rỗng → 0; lẻ → round + warn non_integer_money
  function contentHash(raw: unknown, omitKeys?: readonly string[]): string   // sha256 hex của JSON khoá đã sắp xếp, bỏ omitKeys ở mọi cấp
  function parseReference(description: unknown): { reference: string|null; note: string|null }
  function formatDescription(reference: string, note?: string): string
  ```
  `normalizeProduct(raw, ctx)`, `normalizeBranch`, `normalizeUser`, `normalizeSaleChannel`, `normalizeBankAccount`, `normalizeCustomer`, `normalizeOrder`, `normalizeInvoice` — tất cả `(raw: unknown, ctx: NormalizeContext) => <Kiểu>`. `orderStage(code: number|null): OrderStage`, `invoiceStage(code: number|null): InvoiceStage`.

- [ ] **Bước 1: Viết test thất bại.**
  - `normalize-common`: `toPhoneE164` — `'+84 912-345-678'`, `'0912 345 678'`, `'84912345678'` → `'84912345678'`; `'02438123456'`, `''` → `null`. `toKvPhone('84912345678')` = `'0912345678'`. `toDong(12000.0)` = `12000` không cảnh báo; `toDong(12000.4)` = `12000` và `warn` nhận `{ code: 'non_integer_money' }`. `contentHash({ b: 1, a: { inventories: [1], x: 2 } }, ['inventories'])` = `contentHash({ a: { x: 2 }, b: 1 })`. `parseReference`: các ca ở Review Focus #4 (`'[HL:HL-1] Giao sáng'` → `{ reference: 'HL-1', note: 'Giao sáng' }`, `'[HL:HL-1]'` → note `null`, `'Giao giờ hành chính'` → `{ reference: null, note: 'Giao giờ hành chính' }`, `'[HL:]'`, `'[HL:abc'`, `' [HL:abc]'` → reference `null`). `formatDescription('HL-1')` = `'[HL:HL-1]'`; `formatDescription('HL-1', 'x')` = `'[HL:HL-1] x'`.
  - `normalize-catalog` (dùng `test/fixtures/products-page.json`, `product-detail.json`, `branches.json`, … và builder): mỗi sản phẩm fixture chuẩn hoá được, `id`/`code` khớp `raw`; `basePrice` là số nguyên; `inventories` lấy từ `inventories[]` (`onHand`, `reserved`, `cost`); `conversionValue` mặc định `1` khi thiếu; `attributes` từ `attributes[]` thành `{ name, value }`; thiếu `id` hoặc `code` → ném `KiotVietPayloadError`; trường lạ không làm ném.
  - `normalize-sales` (fixture `customers-page.json`, `order-*-detail.json`, `orders-page.json`, `invoices-page.json`): `normalizeCustomer` đặt `phoneE164`, `buyerType` (`type` 0 → `individual`, 1 → `organization`, khác → `null`); `normalizeOrder` đọc `reference`/`note` từ `description`, `items` từ `orderDetails` (chấp nhận cả object đơn lẻ lẫn mảng — tài liệu ghi lẫn hai kiểu), `status.stage` qua `orderStage`; mã lạ → `'unknown'` và `warn` `unknown_status`. `normalizeInvoice`: `orderId` từ `orderId` (hoặc null), stage theo `invoiceStage`.
  - Bảng mã mặc định (thay bằng bảng của findings nếu khác): `orderStage` 1 `draft`, 2 `delivering`, 3 `completed`, 4 `cancelled`, 5 `confirmed`; `invoiceStage` 1 `completed`, 2 `cancelled`, 3 `processing`, 5 `undeliverable`.
- [ ] **Bước 2: Chạy** `npx vitest run test/normalize-*.test.ts`. Mong đợi: FAIL.
- [ ] **Bước 3: Cài đặt** `src/types.ts`, `src/normalize/*.ts`, `test/helpers/builders.ts` (`rawProduct(over?)`, `rawOrder(over?)`, `rawCustomer(over?)`, `rawInvoice(over?)` theo đúng cấu trúc fixture, dữ liệu giả). `parseReference` dùng regex `^\[HL:([^\]\s][^\]]{0,48}[^\]\s]|[^\]\s])\](?: (.*))?$` (có cờ `s`).
- [ ] **Bước 4: Chạy** `npx vitest run && npx tsc --noEmit`. Mong đợi: PASS.
- [ ] **Bước 5: Commit** `feat: add normalized KiotViet types and normalizers`

---

### Task 5: Client đọc và phân trang

**Files:**
- Tạo: `src/pages.ts`, `src/client.ts`
- Test: `test/pages.test.ts`, `test/client-read.test.ts`

**Interfaces:**
- Consumes: `createTokenProvider` (Task 1), `createHttp`, `Http`, `Query` (Task 2), normalizers + types (Task 4).
- Produces:
  ```ts
  type RawPage = { total: number|null; pageSize: number|null; data: unknown[]; removedIds: number[] };
  function fetchPage(http: Http, path: string, query: Query, o?: RequestOptions): Promise<RawPage>
  function iteratePages(http: Http, path: string, query: Query, o?: { pageSize?: number; signal?: AbortSignal }): AsyncIterable<RawPage>
  type Page<T> = { items: T[]; failures: { id: number|null; reason: string }[]; removedIds: number[]; total: number|null };
  type IterateQuery = { modifiedSince?: Date; includeRemoved?: boolean; pageSize?: number; signal?: AbortSignal };
  // modifiedSince → lastModifiedFrom; includeRemoved → includeRemoveIds=true. /salechannel không có includeRemoveIds: bỏ qua cờ này.
  type KiotVietClientOptions = { clientId: string; clientSecret: string; retailer: string;
    defaults?: { branchId?: number; soldById?: number; saleChannelId?: number };
    baseUrl?: string; tokenUrl?: string; timeoutMs?: number; maxRetries?: number; getRateLimit?: { perHour: number };
    tokenCache?: TokenCache; fetch?: typeof fetch; now?: () => Date; onWarning?: (w: KiotVietWarning) => void;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void> };
  interface KiotVietClient {
    readonly retailer: string;
    getSettings(): Promise<{ allowOrderWhenOutOfStock: boolean; allowSellWhenOrderOutOfStock: boolean; allowSellWhenOutOfStock: boolean; manageCustomerByBranch: boolean }>;
    listTaxes(): Promise<{ taxId: number; name: string; rate: number|null; method: 'deduction'|'direct'|null }[]>;
    iterateProducts(q?: IterateQuery): AsyncIterable<Page<KiotVietProduct>>;
    iterateBranches(q?: IterateQuery): AsyncIterable<Page<KiotVietBranch>>;
    iterateUsers(q?: IterateQuery): AsyncIterable<Page<KiotVietUser>>;
    iterateSaleChannels(q?: IterateQuery): AsyncIterable<Page<KiotVietSaleChannel>>;
    iterateBankAccounts(q?: IterateQuery): AsyncIterable<Page<KiotVietBankAccount>>;
    getProduct(id: number): Promise<KiotVietProduct>;
    getProductByCode(code: string): Promise<KiotVietProduct|null>;   // 404 → null
    getCustomer(id: number): Promise<KiotVietCustomer>;
    getOrder(id: number): Promise<KiotVietOrder>;
    getOrderByCode(code: string): Promise<KiotVietOrder|null>;
    listOrders(q: { modifiedSince: Date; toDate?: Date; status?: number[]; signal?: AbortSignal }): AsyncIterable<Page<KiotVietOrder>>;
    getInvoice(id: number): Promise<KiotVietInvoice>;
    getInvoiceByCode(code: string): Promise<KiotVietInvoice|null>;
    listInvoicesByOrder(orderId: number): Promise<KiotVietInvoice[]>;
    // Task 6 và Task 7 thêm các hàm khách hàng và đơn vào interface này.
  }
  function createKiotVietClient(o: KiotVietClientOptions): KiotVietClient
  ```

- [ ] **Bước 1: Viết test thất bại.**
  - `pages.test.ts`: `fetchPage` chuẩn hoá `removeId`, `removeIds`, `removedIds` đều thành `removedIds`; thiếu `data` → `data: []`; body không phải object → `KiotVietPayloadError`. `iteratePages`: 3 trang với `total: 250`, `pageSize: 100` → gửi `currentItem` 0, 100, 200 và dừng; `total` thiếu → dừng khi trang trả < `pageSize` bản ghi; trang rỗng → dừng; `signal` đã abort → dừng trước request tiếp theo.
  - `client-read.test.ts` (fakeFetch, token response đầu tiên):
    - `iterateProducts({ modifiedSince, includeRemoved: true })` gửi `/products` với `includeInventory=true`, `includeRemoveIds=true`, `lastModifiedFrom`, `orderBy=modifiedDate`, `orderDirection=Asc` (theo findings), `pageSize=100`; bản ghi thiếu `code` vào `failures`, không làm dừng.
    - `getSettings()` từ `test/fixtures/settings.json` ánh xạ `AllowSellWhenOutStock` → `allowSellWhenOutOfStock`, v.v.
    - `getProductByCode('X')` nhận 404 → `null`.
    - `listInvoicesByOrder(55)` gửi `GET /invoices?orderId=55` (đi hết các trang) và trả hoá đơn đã chuẩn hoá.
    - `iterateSaleChannels` gọi `/salechannel`; `iterateBankAccounts` gọi `/BankAccounts`.
    - `createKiotVietClient` thiếu `clientId`/`clientSecret`/`retailer` → `kind: 'config'`.
- [ ] **Bước 2: Chạy** `npx vitest run test/pages.test.ts test/client-read.test.ts`. Mong đợi: FAIL.
- [ ] **Bước 3: Cài đặt** `src/pages.ts`, `src/client.ts`. Normalizer ném `KiotVietPayloadError` → đưa vào `failures` với `id` đọc được (nếu có). `onWarning` truyền vào `ctx.warn`.
- [ ] **Bước 4: Chạy** `npx vitest run && npx tsc --noEmit`. Mong đợi: PASS.
- [ ] **Bước 5: Commit** `feat: add read client with pagination`

---

### Task 6: Khách hàng

**Files:**
- Tạo: `src/customers.ts`
- Sửa: `src/client.ts` (thêm 3 hàm)
- Test: `test/customers.test.ts`

**Interfaces:**
- Consumes: `Http`, `toPhoneE164`, `toKvPhone`, `normalizeCustomer` (Task 2, 4), client (Task 5).
- Produces: `CustomerInput` (đúng như §7.5 của spec); `validateCustomerInput(input: CustomerInput, mode: 'create'|'update'): void` (ném `validation`); `buildCustomerBody(input: CustomerInput): Record<string, unknown>`; thêm vào `KiotVietClient`:
  ```ts
  findCustomers(q: { phone: string } | { code: string }): Promise<KiotVietCustomer[]>;
  createCustomer(input: CustomerInput): Promise<KiotVietCustomer>;
  updateCustomer(id: number, input: Partial<CustomerInput>): Promise<KiotVietCustomer>;
  ```

- [ ] **Bước 1: Viết test thất bại** (`test/customers.test.ts`):
  - `findCustomers({ phone })` — ca Review Focus #3: query `contactNumber=0912345678`; response có khách `0912345678` và `09123456789` → chỉ trả khách đầu. `{ phone: 'abc' }` → `validation`, 0 request API. `{ code: 'KH01' }` → `GET /customers?code=KH01`.
  - `buildCustomerBody` — `{ name: 'A', phone: '+84912345678', gender: 'female', einvoice: { buyerType: 'organization', organization: 'Cty', taxCode: '0101', address: 'HN', email: 'a@x.vn' } }` → body có `name: 'A'`, `contactNumber: '0912345678'`, `gender: false`, `type: 1`, `organization: 'Cty'`, `taxCode: '0101'`, `addressEInvoice: 'HN'`, `emailEInvoice: 'a@x.vn'`; không có khoá `undefined`. `note` → `comments`; `branchId: 3` → `branchId: [3]`; `einvoice.idNumber` → `passportNumber`; `buyerName` → `buyerNameEInvoice`; `bankAccount` → `bankNumberEinv`; `bankName` → `bankNameEinv`; `budgetCode` → `budgetCodeEInvoice`; `administrativeAreaId` → `administrativeAreaIdEInvoice`; `phone` của einvoice → `contactNumberEInvoice`. (`nameEInvoice`: điền bằng `organization` nếu findings cho thấy cần; nếu không, bỏ.)
  - `validateCustomerInput` — `organization` thiếu `organization`, `taxCode` hoặc `address` → `validation`; `taxCode` 51 ký tự → `validation`; `name` rỗng khi `create` → `validation`.
  - `createCustomer` — gửi `POST /customers` với body trên, trả `KiotVietCustomer`; response bọc `{ data: {...} }` hay trả thẳng object đều đọc được.
  - `updateCustomer(7, { einvoice: {...} })` — nếu findings nói `PUT /customers` **không** nhận trường HĐĐT: ném `unsupported`, 0 request. Nếu có nhận: gửi `PUT /customers/7`. Viết test theo đúng findings.
- [ ] **Bước 2: Chạy** `npx vitest run test/customers.test.ts`. Mong đợi: FAIL.
- [ ] **Bước 3: Cài đặt** `src/customers.ts` và 3 hàm trong `src/client.ts`. Khi API khớp một phần (findings câu 11), lọc phía client theo `toPhoneE164(contactNumber) === toPhoneE164(phone)`.
- [ ] **Bước 4: Chạy** `npx vitest run && npx tsc --noEmit`. Mong đợi: PASS.
- [ ] **Bước 5: Commit** `feat: add customer lookup and creation with e-invoice buyer info`

---

### Task 7: Đơn đặt hàng

**Files:**
- Tạo: `src/orders.ts`
- Sửa: `src/client.ts` (thêm 4 hàm)
- Test: `test/orders.test.ts`

**Interfaces:**
- Consumes: `Http`, `formatKvTime`, `formatDescription`, `normalizeOrder`, `listInvoicesByOrder`, `getOrder` (Task 2, 4, 5).
- Produces: `CreateOrderInput` (đúng như §7.4 của spec, gồm `expectedTotal?`); `validateOrderInput(input, defaults): void`; `buildOrderBody(input, defaults, now: Date): Record<string, unknown>`;
  ```ts
  type CreatedOrder = { id: number; code: string; reference: string; status: KiotVietOrder['status']; total: number; warnings: KiotVietWarning[]; raw: unknown };
  type OrderInvoicing = { order: KiotVietOrder; invoices: KiotVietInvoice[]; activeInvoice: KiotVietInvoice|null; invoiced: boolean; warnings: KiotVietWarning[] };
  // thêm vào KiotVietClient:
  createOrder(input: CreateOrderInput): Promise<CreatedOrder>;
  findOrderByReference(reference: string, o: { since: Date }): Promise<KiotVietOrder[]>;
  getOrderInvoicing(orderId: number): Promise<OrderInvoicing>;
  cancelOrder(id: number, o?: { voidPayments?: boolean }): Promise<{ alreadyCancelled: boolean }>;
  ```

- [ ] **Bước 1: Viết test thất bại** (`test/orders.test.ts`, `now` = `2026-12-15T01:00:00Z`, `defaults: { branchId: 9, soldById: 4 }`):
  - `buildOrderBody` — input `{ reference: 'HL-1', customer: { id: 5 }, items: [{ product: { code: 'SP1' }, quantity: 2, unitPrice: 150000, discount: 10000, taxId: 4 }], orderDiscount: 5000, note: 'Giao sáng', delivery: { receiver: 'B', phone: '0912345678', address: '1 Phố', fee: 30000, trackingCode: 'VTP1', partnerCode: 'VTP', weightGrams: 500 }, prepayment: { amount: 100000, method: 'transfer', bankAccountId: 2 } }` → body: `makeInvoice: false`, `branchId: 9`, `soldById: 4`, `purchaseDate: '2026-12-15T08:00:00'`, `description: '[HL:HL-1] Giao sáng'`, `discount: 5000`, `customer: { id: 5 }`, `orderDetails: [{ productCode: 'SP1', quantity: 2, price: 150000, discount: 10000, OrderDetailTaxs: [{ taxId: 4 }] }]`, `orderDelivery: { receiver: 'B', contactNumber: '0912345678', address: '1 Phố', price: 30000, deliveryCode: 'VTP1', partnerDelivery: { code: 'VTP' }, weight: 500 }`, `method: 'Transfer'`, `totalPayment: 100000`, `accountId: 2`. Không có `prepayment` → `totalPayment: 0`, không có `method`/`accountId`. (Sửa tên/khoá theo findings câu 2, 3.)
  - `validateOrderInput` → `validation`, 0 request, cho: `reference` `''`, `'a]b'`, 51 ký tự, `' HL-1'`; `items: []`; `quantity: 0`, `-1`, `NaN`; `unitPrice: 1.5`, `-1`; `orderDiscount: 0.5`; thiếu `branchId` ở cả input lẫn defaults.
  - `createOrder` — gửi đúng 1 `POST /orders`, trả `CreatedOrder` với `reference: 'HL-1'`; `expectedTotal: 290000` mà response `total: 285000` → `warnings` có `total_mismatch`, **không** có request `DELETE`. POST timeout → `uncertain`, 1 request (đã có ở Task 2; ở đây kiểm tra lỗi đi xuyên qua `createOrder` không bị bọc thành kind khác).
  - `findOrderByReference('HL-1', { since })` — `GET /orders` có `lastModifiedFrom`; response có đơn `[HL:HL-1]`, `[HL:HL-10] x`, `[HL:HL-1] y`, `abc` → trả 2 đơn (`HL-1`), không có `HL-10`.
  - `getOrderInvoicing(55)` — không hoá đơn → `{ invoiced: false, activeInvoice: null }`; 1 hoá đơn `cancelled` + 1 `completed` → `activeInvoice` là cái `completed`, `invoiced: true`; 2 hoá đơn chưa huỷ → `warnings` có `multiple_active_invoices`, `activeInvoice` là cái có `id` nhỏ hơn.
  - `cancelOrder(55)` — có hoá đơn chưa huỷ → `conflict`, `existing` là hoá đơn đó, **không** có request `DELETE`; đơn stage `cancelled` → `{ alreadyCancelled: true }`, không `DELETE`; còn lại → `DELETE /orders/55?IsVoidPayment=false`, `{ alreadyCancelled: false }`; `{ voidPayments: true }` → `IsVoidPayment=true`. (Nếu findings cho thấy đơn đã xoá trả 404 ở `GET`: `getOrder` 404 trong `cancelOrder` → `{ alreadyCancelled: true }`.)
  - `không bao giờ chạm endpoint hoá đơn ghi` — chạy cả bộ test này với fakeFetch ghi mọi request; khẳng định không request nào có method khác GET tới đường dẫn bắt đầu `/invoices` hoặc `/payments`.
- [ ] **Bước 2: Chạy** `npx vitest run test/orders.test.ts`. Mong đợi: FAIL.
- [ ] **Bước 3: Cài đặt** `src/orders.ts` và 4 hàm trong `src/client.ts`. `product: { id }` → `productId`, `{ code }` → `productCode`. `method`: `cash` → `'Cash'`, `card` → `'Card'`, `transfer` → `'Transfer'`. Bỏ mọi khoá có giá trị `undefined` khỏi body.
- [ ] **Bước 4: Chạy** `npx vitest run && npx tsc --noEmit`. Mong đợi: PASS.
- [ ] **Bước 5: Commit** `feat: add order creation, lookup by reference, invoicing status and cancel`

---

### Task 8: Interface lưu trữ và memory store

**Files:**
- Sửa: `src/types.ts` (thêm kiểu store)
- Tạo: `src/store/memory.ts`
- Test: `test/store-contract.ts` (bộ test dùng chung), `test/memory-store.test.ts`

**Interfaces:**
- Consumes: kiểu Task 4, `contentHash` (Task 4).
- Produces:
  ```ts
  type UpsertResult = { inserted: number; updated: number; skippedStale: number };
  type SyncState = { retailer: string; resource: Resource; cursorAt: Date|null; runsSinceFullScan: number;
    lastRunAt: Date|null; lastSuccessAt: Date|null; lastError: string|null };
  interface KiotVietStore {
    upsert<R extends Resource>(resource: R, rows: ResourceRecord[R][]): Promise<UpsertResult>;
    markRemoved(resource: Resource, retailer: string, ids: number[], at: Date): Promise<number>;        // số bản chuyển sang removed
    markMissingRemoved(resource: Resource, retailer: string, seenIds: number[], at: Date): Promise<number>; // đánh dấu mọi bản chưa removed không nằm trong seenIds
    getSyncState(retailer: string, resource: Resource): Promise<SyncState|null>;
    setSyncState(state: SyncState): Promise<void>;
    withLock<T>(retailer: string, resource: Resource, fn: () => Promise<T>): Promise<T|null>;
  }
  function createMemoryStore(): KiotVietStore & { rows<R extends Resource>(resource: R, retailer: string): ResourceRecord[R][] }
  function storeContract(name: string, make: () => Promise<{ store: KiotVietStore; rows: (resource: Resource, retailer: string) => Promise<unknown[]>; cleanup?: () => Promise<void> }>): void
  ```

- [ ] **Bước 1: Viết `test/store-contract.ts`** (Task 11 dùng lại cho Postgres) và `test/memory-store.test.ts` gọi nó. Các ca:
  - upsert mới → `inserted: 1`; cùng bản, cùng `modifiedAt`, nội dung khác → `updated: 1`; `modifiedAt` cũ hơn → `skippedStale: 1`, dữ liệu không đổi; cả hai thiếu `modifiedAt`, cùng `contentHash` → `skippedStale: 1`; khác hash → `updated: 1`.
  - sản phẩm: upsert lần 2 với `inventories` khác (cùng `modifiedAt`) → tồn được thay toàn bộ (chi nhánh vắng mặt bị bỏ); bản bị `skippedStale` thì tồn **không** đổi.
  - `markRemoved('products', 'r1', [1, 2], at)` với chỉ id 1 tồn tại → trả `1`; bản 1 có `isRemoved: true`. Upsert lại bản 1 (kể cả `modifiedAt` cũ hơn) → `isRemoved: false` (khôi phục).
  - `markMissingRemoved('branches', 'r1', [1], at)` với bản 1, 2, 3 → trả `2`; bản của retailer khác không bị đụng.
  - `getSyncState` chưa có → `null`; `setSyncState` rồi đọc lại → bằng nhau.
  - `withLock` lồng cùng khoá → lần trong trả `null`; khác resource → chạy được; `fn` ném → khoá được nhả.
- [ ] **Bước 2: Chạy** `npx vitest run test/memory-store.test.ts`. Mong đợi: FAIL.
- [ ] **Bước 3: Cài đặt** `src/store/memory.ts`. Hash sản phẩm: `contentHash(raw, ['inventories', 'modifiedDate'])`; các resource khác `contentHash(raw, ['modifiedDate'])`.
- [ ] **Bước 4: Chạy** `npx vitest run && npx tsc --noEmit`. Mong đợi: PASS.
- [ ] **Bước 5: Commit** `feat: add KiotVietStore interface and memory store`

---

### Task 9: `syncRetailer`

**Files:**
- Tạo: `src/sync.ts`
- Test: `test/sync.test.ts`

**Interfaces:**
- Consumes: `KiotVietClient.iterate*` (Task 5), `KiotVietStore` (Task 8).
- Produces:
  ```ts
  type ResourceReport = { mode: 'backfill'|'incremental'|'full'; fetched: number; inserted: number; updated: number; skippedStale: number;
    removed: number; failed: number; failures: { id: number|null; reason: string }[]; from: Date|null; to: Date;
    durationMs: number; incomplete: boolean; skippedLocked?: boolean; error?: string };
  type SyncReport = { retailer: string; startedAt: Date; resources: Partial<Record<Resource, ResourceReport>> };
  type SyncRetailerOptions = { client: KiotVietClient; store: KiotVietStore; resources?: Resource[];
    overlapMs?: number; fullScanEvery?: number; now?: () => Date; signal?: AbortSignal };
  function syncRetailer(o: SyncRetailerOptions): Promise<SyncReport>
  function resetCursor(store: KiotVietStore, retailer: string, resource: Resource, at: Date|null): Promise<void>
  ```

Luồng (§7.9): resource chạy tuần tự trong `withLock`; khoá bận → `skippedLocked: true`. `runStartedAt = now()`.
- `products`: không có cursor → `backfill`; `runsSinceFullScan + 1 >= fullScanEvery` → `full`; còn lại → `incremental` (`modifiedSince = cursorAt − overlapMs`, `includeRemoved: true`, `markRemoved(removedIds)`). `backfill`/`full` không gửi `modifiedSince`; khi đi hết trang không lỗi **và** `fetched + failed >= total` của trang đầu → `markMissingRemoved(seenIds)`; ngược lại `incomplete: true`, không đánh dấu. Thành công: `cursorAt = runStartedAt`; `runsSinceFullScan` = `0` sau `backfill`/`full`, `+1` sau `incremental`.
- `branches`, `users`, `saleChannels`, `bankAccounts`: luôn `full`, cùng quy tắc `markMissingRemoved`.
- Lỗi chuẩn hoá → `failed`. Lỗi upsert một lô → thử từng bản; lỗi hết cả lô → lỗi resource. Lỗi API sau khi hết lượt thử → `error` (chuỗi đã scrub), `lastError`, **không** dời cursor, không đổi `runsSinceFullScan`. `syncRetailer` chỉ ném `validation` khi tham số sai (`overlapMs < 0`, `fullScanEvery < 1`, resource lạ).

- [ ] **Bước 1: Viết test thất bại** (client giả qua fakeFetch hoặc stub `KiotVietClient`, memory store, `now` giả):
  - `backfill lần đầu` — 2 trang sản phẩm (`total: 150`) → `mode: 'backfill'`, `inserted: 150`, `cursorAt = runStartedAt`, `runsSinceFullScan: 0`; request không có `lastModifiedFrom`.
  - `đối soát` — cursor `T` → request có `lastModifiedFrom = T − 10 phút`, `includeRemoveIds=true`; `removeId: [3]` → bản 3 `isRemoved`, `removed: 1`; `runsSinceFullScan` tăng 1.
  - `quét toàn bộ định kỳ` — `fullScanEvery: 2`, state `runsSinceFullScan: 1` → `mode: 'full'`; sản phẩm 9 có trong store nhưng không có trong API → bị đánh dấu xoá.
  - Review Focus #5: trang 3/5 trả 500 hết lượt thử → `error` có giá trị, không bản nào bị `markMissingRemoved`, `cursorAt`/`runsSinceFullScan` không đổi, sản phẩm của trang 1–2 vẫn trong store; quét đủ trang mà thấy 140 < `total: 150` → `incomplete: true`, `removed: 0`.
  - `danh mục nhỏ` — `branches` có 2 bản trong API, store có 3 → `mode: 'full'`, `removed: 1`.
  - `lỗi chuẩn hoá` — 1 sản phẩm thiếu `code` → `failed: 1`, `failures[0].reason` có giá trị, lượt vẫn thành công.
  - `khoá bận` — chạy `syncRetailer` khi `withLock` của `products` đang giữ → `products.skippedLocked: true`, resource khác vẫn chạy.
  - `lỗi resource không chặn resource khác` — `/branches` lỗi 500 → `branches.error`, `products` vẫn xong.
  - `tham số sai` — `fullScanEvery: 0` → `validation`.
- [ ] **Bước 2: Chạy** `npx vitest run test/sync.test.ts`. Mong đợi: FAIL.
- [ ] **Bước 3: Cài đặt** `src/sync.ts`.
- [ ] **Bước 4: Chạy** `npx vitest run && npx tsc --noEmit`. Mong đợi: PASS.
- [ ] **Bước 5: Commit** `feat: add syncRetailer for catalog backfill and reconciliation`

---

### Task 10: Schema Postgres

**Files:**
- Tạo: `src/postgres/schema.ts`
- Test: `test/postgres-schema.test.ts`

**Interfaces:**
- Produces: `kiotvietSchemaSql: { up: string; down: string }` — các bảng, cột, khoá, chỉ mục ở §7.8 của spec, thêm cột `runs_since_full_scan integer NOT NULL DEFAULT 0` vào `kiotviet_sync_state`. `kiotviet_products (retailer, code)` là **chỉ mục thường** (không unique) nếu findings câu 7 cho thấy mã có thể dùng lại sau xoá; nếu không, unique có điều kiện `WHERE NOT is_removed`. Tiền `bigint`; số lượng/tồn `numeric`; thời gian `timestamptz`.

- [ ] **Bước 1: Viết test** `postgres-schema.test.ts`: `up` chứa `CREATE TABLE` cho đủ 7 bảng `kiotviet_products`, `kiotviet_product_inventories`, `kiotviet_branches`, `kiotviet_users`, `kiotviet_sale_channels`, `kiotviet_bank_accounts`, `kiotviet_sync_state`; chứa `ON DELETE CASCADE`; `down` chứa `DROP TABLE` cho đủ 7 bảng, bảng `kiotviet_product_inventories` drop trước `kiotviet_products`.
- [ ] **Bước 2: Chạy** `npx vitest run test/postgres-schema.test.ts`. Mong đợi: FAIL.
- [ ] **Bước 3: Cài đặt** `src/postgres/schema.ts`.
- [ ] **Bước 4: Chạy** `npx vitest run`. Mong đợi: PASS.
- [ ] **Bước 5: Commit** `feat: add Postgres schema SQL`

---

### Task 11: Postgres store

**Files:**
- Tạo: `src/postgres/store.ts`, `src/postgres/index.ts`
- Test: `test/postgres.int.test.ts`

**Interfaces:**
- Consumes: `KiotVietStore`, `storeContract` (Task 8), `kiotvietSchemaSql` (Task 10).
- Produces:
  ```ts
  type PgQueryable = { query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount: number|null }> };
  type PgPoolLike = PgQueryable & { connect(): Promise<PgQueryable & { release(): void }> };
  function createPostgresStore(pool: PgPoolLike, o?: { schema?: string }): KiotVietStore
  ```
  `src/postgres/index.ts` export `createPostgresStore`, `kiotvietSchemaSql`, `PgPoolLike`.

- [ ] **Bước 1: Viết `test/postgres.int.test.ts`** — `describe.skipIf(!process.env.KIOTVIET_TEST_DATABASE_URL)`; tạo schema tạm `kv_test_<ts>`, chạy `up` trong đó, gọi `storeContract('postgres', …)`; thêm ca: chuỗi chứa `\u0000` ghi được (đã bị bỏ ký tự); hai `withLock` cùng khoá từ hai kết nối → cái sau trả `null`; dọn schema ở `afterAll`.
- [ ] **Bước 2: Chạy** với Postgres thật: `docker run --rm -e POSTGRES_PASSWORD=throwaway -p 127.0.0.1:55433:5432 postgres:16` rồi `KIOTVIET_TEST_DATABASE_URL=postgres://postgres:throwaway@127.0.0.1:55433/postgres npx vitest run test/postgres.int.test.ts`. Mong đợi: FAIL.
- [ ] **Bước 3: Cài đặt** `src/postgres/store.ts` theo mẫu `@hl/pancake/src/postgres/store.ts`: `INSERT … ON CONFLICT … DO UPDATE … WHERE <mới hơn hoặc đang removed>`, một lô một transaction, thay tồn trong cùng transaction chỉ khi sản phẩm được ghi; `withLock` bằng `pg_try_advisory_lock` trên kết nối riêng, khoá = hash của `(schema, retailer, resource)`.
- [ ] **Bước 4: Chạy** lại lệnh ở Bước 2 và `npx vitest run && npx tsc --noEmit`. Mong đợi: PASS (test int chạy, các test khác PASS).
- [ ] **Bước 5: Commit** `feat: add Postgres store`

---

### Task 12: Export, README, test API thật, build

**Files:**
- Tạo: `src/index.ts`, `README.md`, `test/integration.live.test.ts`, `test/exports.test.ts`

**Interfaces:**
- Consumes: mọi thứ ở trên.
- Produces: `src/index.ts` export `createKiotVietClient`, `syncRetailer`, `resetCursor`, `createMemoryStore`, `fetchAccessToken`, `KiotVietError`, `KiotVietPayloadError`, các normalizer, `toPhoneE164`, `parseReference`, và mọi kiểu công khai (`KiotVietClient`, `KiotVietClientOptions`, `CreateOrderInput`, `CreatedOrder`, `OrderInvoicing`, `CustomerInput`, `KiotVietProduct`, `KiotVietOrder`, `KiotVietInvoice`, `KiotVietCustomer`, `KiotVietStore`, `SyncReport`, `ResourceReport`, `Resource`, `SyncState`, `UpsertResult`, `KiotVietWarning`, `KiotVietErrorKind`, `TokenCache`, `CachedToken`).

- [ ] **Bước 1: Viết test.**
  - `exports.test.ts`: import từ `../src/index.js` có đủ các hàm trên; import `../src/postgres/index.js` có `createPostgresStore`, `kiotvietSchemaSql`.
  - `integration.live.test.ts`: `describe.skipIf(!process.env.KIOTVIET_CLIENT_ID)`; **chỉ đọc**: `getSettings`, trang đầu `iterateProducts`, `iterateBranches`, `listTaxes`; `syncRetailer` với memory store, `resources: ['branches', 'saleChannels']` → không có `error`.
- [ ] **Bước 2: Viết `README.md`** (tiếng Việt, theo §9 của spec): cài vào `@hl/api`; lấy client_id/secret; các thiết lập KiotViet cần bật; ví dụ `createKiotVietClient`; luồng đẩy đơn (tra/tạo khách → kiểm tra mọi dòng đã ghép và sản phẩm chưa `isRemoved`, `allowsSale` → `createOrder` với `expectedTotal` → lưu `id`/`code`); quy tắc `uncertain` → `findOrderByReference`; khoá chống bấm đôi phía app; kế toán chuyển đơn thành hoá đơn trên KiotViet và app đọc bằng `getOrderInvoicing`; `cancelOrder` và `conflict`; migration dùng `kiotvietSchemaSql`; worker 15 phút gọi `syncRetailer`; ví dụ bảng ghép sản phẩm; giới hạn đã biết (tồn trong bảng chỉ để tham khảo; hạn mức GET tính theo từng tiến trình; package không phát hành HĐĐT). Thêm đường dẫn spec, `docs/kiotviet-api/`, `docs/dev-findings.md`.
- [ ] **Bước 3: Chạy** `npx vitest run && npx tsc --noEmit && npm run build`. Mong đợi: PASS; `dist/index.js`, `dist/index.d.ts`, `dist/postgres/index.js` tồn tại.
- [ ] **Bước 4: Nhờ người dùng chạy** `KIOTVIET_CLIENT_ID=… KIOTVIET_CLIENT_SECRET=… KIOTVIET_RETAILER=<cửa hàng thử> npx vitest run test/integration.live.test.ts`. Mong đợi: PASS.
- [ ] **Bước 5: Commit** `feat: public exports, README and live read-only test`
