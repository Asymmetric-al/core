---
title: Opt-out of Automatic Static Optimization
---

## Why This Warning Occurred

You are using `getInitialProps` in your [Custom `<App>`](../pages/building-your-application/routing/custom-app.md) file.

This causes **all pages** that do not use [`getStaticProps`](../pages/building-your-application/data-fetching/get-static-props.md) into Server-side Rendering (at runtime) and disables [Automatic Static Optimization](../pages/building-your-application/rendering/automatic-static-optimization.md).

## Possible Ways to Fix It

Verify if you need to use `getInitialProps` in `pages/_app`. There are some valid use cases for this, but it's often better to use `getInitialProps` in individual pages.

- Check for any [higher-order components](https://reactjs.org/docs/higher-order-components.html) that may have added `getInitialProps` to your [Custom `<App>`](../pages/building-your-application/routing/custom-app.md).
- If you previously copied the [Custom `<App>`](../pages/building-your-application/routing/custom-app.md) example from the old docs, you can remove `getInitialProps`.

The following `getInitialProps` can be removed:

```jsx filename="pages/_app.js"
class MyApp extends App {
  // Remove me, I do nothing!
  static async getInitialProps({ Component, ctx }) {
    let pageProps = {}

    if (Component.getInitialProps) {
      pageProps = await Component.getInitialProps(ctx)
    }

    return { pageProps }
  }

  render() {
    // ...
  }
}
```
