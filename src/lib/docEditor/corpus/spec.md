## 4. Behaviour

4.1. The client **MUST** send `If-Match`.
4.2. The server **SHOULD** answer within 200 ms.

Term
: a definition that GitHub's Markdown has no idea about

| Code | Meaning |
|---|---|
| `409` | Conflict: see [§5](#5-errors) |
| `412` | The tag didn't match |

### 4.3 Errors

- `E_STALE`

  The text moved. Reload it.

- `E_GONE`

  Somebody deleted it.
  ```json
  { "error": "gone" }
  ```

<a name="5-errors"></a>
## 5. Errors
See 4.3.
