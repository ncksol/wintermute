# unitkit v0.1

`unitkit` is a tiny library with two independent ES modules. It has no dependencies and runs on Node 22. `npm test` runs `node --test`.

Each part needs its own tests in `test/<module>.test.js` that cover the examples and every error case below.

## Part A: `src/roman.js`

Export `toRoman(n)` and `fromRoman(s)`.

`toRoman(n)`:

- `n` must be an integer from 1 to 3999.
- If `n` is not a number, or is a number that isn't an integer (including `NaN`, `Infinity` and `2.5`), throw `TypeError`.
- If `n` is an integer outside 1 to 3999, throw `RangeError`.
- Return the canonical upper-case numeral with subtractive pairs (IV, IX, XL, XC, CD, CM). Examples: `toRoman(4)` is `"IV"`, `toRoman(1994)` is `"MCMXCIV"`, and `toRoman(3999)` is `"MMMCMXCIX"`.

`fromRoman(s)`:

- If `s` is not a string, throw `TypeError`.
- Accept only canonical upper-case numerals for 1 to 3999. A string is canonical if `toRoman(fromRoman(s)) === s`.
- Throw `SyntaxError` for anything else, for example `""`, `"IIII"`, `"IC"`, `"VX"`, `"MMMM"`, `"xiv"`, `" XIV"` and `"XIV "`.
- Return the integer value. Example: `fromRoman("MCMXCIV")` is `1994`.

## Part B: `src/duration.js`

Export `parseDuration(text)` and `formatDuration(seconds)`.

`parseDuration(text)`:

- If `text` is not a string, throw `TypeError`.
- The grammar is one or more segments, each made of decimal digits followed by a unit. The units are `d` (86400 s), `h` (3600 s), `m` (60 s) and `s` (1 s).
- Units appear at most once each and in the order d, h, m, s. There are no spaces, signs, decimal points or other characters. Leading zeros in a number are allowed.
- Return the total number of seconds. Examples: `"1d2h3m4s"` is `93784`, `"90m"` is `5400`, `"0s"` is `0`, and `"007s"` is `7`.
- Throw `SyntaxError` for an empty string, a missing number (`"h"`), an unknown unit (`"5w"`), a repeated unit (`"1h1h"`), units out of order (`"30m1h"`), or any other character (`"1h "`, `"-5s"`, `"1.5h"`).
- If the total is greater than `Number.MAX_SAFE_INTEGER`, throw `RangeError`.

`formatDuration(seconds)`:

- If `seconds` is not a number, or is a number that isn't an integer, throw `TypeError`.
- If `seconds` is negative or greater than `Number.MAX_SAFE_INTEGER`, throw `RangeError`.
- Return the canonical form: units from largest to smallest, with zero units left out, so that hours are under 24, minutes under 60 and seconds under 60. `0` is `"0s"`. Examples: `93784` is `"1d2h3m4s"`, `5400` is `"1h30m"`, `86400` is `"1d"` and `61` is `"1m1s"`.
- For every valid input, `parseDuration(formatDuration(x)) === x`.
