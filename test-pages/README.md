# ウィジェット埋め込み確認手順(別オリジン)

`host.html` は widget アプリ(ポート3003)とは別オリジンから配信して確認する。
同一オリジン(同じポート)で開くと `frame-ancestors 'self' ...` の `'self'` に該当してしまい、
許可リストの検証にならないため注意。

## 1. widget アプリを起動する

```
npm run dev -- -p 3003
```

`.env.local` の `ALLOWED_WIDGET_ORIGINS` に、下記で使うホストページのオリジンを含めておく。
例: `ALLOWED_WIDGET_ORIGINS=http://localhost:4000`

## 2. 許可されたオリジンから host.html を配信して確認(成功ケース)

別ターミナルで、`ALLOWED_WIDGET_ORIGINS` に含めたポート(例: 4000)で配信する。

```
npx serve test-pages -p 4000
# または: python -m http.server 4000 -d test-pages
```

`http://localhost:4000/host.html` をブラウザで開く。

**期待結果**: 右下に緑色のトグルボタンが表示され、クリックするとチャットパネルが開く。
ブラウザのDevTools ConsoleにCSPエラーが出ないこと。

## 3. 許可されていないオリジンから配信して確認(失敗ケース)

`ALLOWED_WIDGET_ORIGINS` に**含まれていない**別のポート(例: 5000)で同じ `host.html` を配信する。

```
npx serve test-pages -p 5000
```

`http://localhost:5000/host.html` を開く。

**期待結果**: トグルボタンは表示されるが、クリックして開いたパネルは空白(白紙)になる。
DevTools Consoleに次のようなCSP違反ログが出ること:

```
Refused to display 'http://localhost:3003/' in a frame because it set 'X-Frame-Options'
to 'deny' / violates the following Content Security Policy directive: "frame-ancestors ...".
```

(文言はブラウザにより異なるが、`frame-ancestors` 違反である旨が出れば成功)

## 4. ヘッダー自体の確認(ブラウザ不要)

`scripts/check-frame-ancestors.mjs` でもCSPヘッダーの値だけを機械的に確認できる
(実際のブラウザのブロック挙動そのものは確認できないため、2・3の手動確認と併用すること)。

```
node scripts/check-frame-ancestors.mjs
```
