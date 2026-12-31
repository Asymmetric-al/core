"use client";

import { Input as InputPrimitive } from "@base-ui/react/input";

import { mergeBaseUIClassName } from "../../lib/base-ui";
import { inputStyles } from "../../lib/input-styles";

function Input({
  className,
  touchSize,
  type,
  ...props
}: InputPrimitive.Props & { touchSize?: "comfortable" }) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={mergeBaseUIClassName(
        [inputStyles, touchSize === "comfortable" && "min-h-11"],
        className,
      )}
      {...props}
    />
  );
}

export { Input };
