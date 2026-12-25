```
plain fence
```

~~~js {1,3-4} title="x.js"
const s = "```";
~~~

````markdown
```js
nested fence
```
````

    indented code

    with a gap
      and more indent

```mermaid
graph TD;
  A-->B;
```

``` python
  leading space kept
trailing space kept   
```

```
```

Text, then a fence straight under it:
```sh
ls
```
and text straight after it.

```
never closed
  at all
