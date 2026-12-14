"use client";

import { Field as FieldPrimitive } from "@base-ui/react/field";
import { createFormHook, createFormHookContexts } from "@tanstack/react-form";
import * as React from "react";

import { hasMessageText } from "../../lib/api-body";
import {
  isBigInteger,
  isNumeric,
  isPrimitiveValue,
  isText,
} from "../../lib/guards";
import { isEmptyNode } from "../../lib/react-node";
import { cn } from "../../lib/utils";
import { Button } from "../shadcn/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "../shadcn/field";
import { Input } from "../shadcn/input";
import { NumberField, NumberFieldInput } from "../shadcn/number-field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectGroup,
  SelectTrigger,
  SelectValue,
} from "../shadcn/select";
import { Switch } from "../shadcn/switch";
import { Textarea } from "../shadcn/textarea";

type AsymFieldError = {
  message?: string;
};

type AsymFieldBaseProps = {
  className?: string;
  contentClassName?: string;
  description?: React.ReactNode;
  descriptionClassName?: string;
  errorClassName?: string;
  label?: React.ReactNode;
  labelClassName?: string;
  orientation?: "vertical" | "horizontal" | "responsive";
};

type AsymTextFieldProps = AsymFieldBaseProps & {
  autoComplete?: React.ComponentProps<typeof Input>["autoComplete"];
  disabled?: boolean;
  id?: string;
  inputClassName?: string;
  inputMode?: React.ComponentProps<typeof Input>["inputMode"];
  name?: string;
  placeholder?: string;
  type?: React.ComponentProps<typeof Input>["type"];
};

type AsymNumberFieldProps = AsymFieldBaseProps & {
  allowEmpty?: boolean;
  disabled?: boolean;
  id?: string;
  inputClassName?: string;
  max?: number;
  min?: number;
  name?: string;
  placeholder?: string;
  step?: number | "any";
};

type AsymTextareaFieldProps = AsymFieldBaseProps & {
  disabled?: boolean;
  id?: string;
  inputClassName?: string;
  name?: string;
  placeholder?: string;
  rows?: number;
};

export type AsymSelectOption = {
  disabled?: boolean;
  label: React.ReactNode;
  value: string;
};

type AsymSelectFieldProps = AsymFieldBaseProps & {
  disabled?: boolean;
  id?: string;
  name?: string;
  options: readonly AsymSelectOption[];
  placeholder?: string;
  triggerClassName?: string;
};

type AsymSwitchFieldProps = AsymFieldBaseProps & {
  checkedLabel?: React.ReactNode;
  disabled?: boolean;
  id?: string;
  name?: string;
  switchClassName?: string;
};

type AsymSubmitButtonProps = React.ComponentProps<typeof Button> & {
  pendingChildren?: React.ReactNode;
};

function flattenFieldErrors(errors: unknown[]): AsymFieldError[] {
  const messages = new Set<string>();

  for (const error of errors) {
    if (isText(error)) {
      if (error.length > 0) {
        messages.add(error);
      }
    } else if (hasMessageText(error) && error.message.length > 0) {
      messages.add(error.message);
    } else if (error instanceof Error) {
      messages.add(error.toString());
    } else if (isNumeric(error)) {
      if (error !== 0 && !Number.isNaN(error)) {
        messages.add(String(error));
      }
    } else if (isBigInteger(error)) {
      if (error !== 0n) {
        messages.add(String(error));
      }
    } else if (error === true) {
      messages.add(String(error));
    } else if (error !== false && error !== null && error !== undefined) {
      messages.add(Object.prototype.toString.call(error));
    }
  }

  return [...messages].map((message) => ({ message }));
}

const {
  fieldContext: asymFieldContext,
  formContext: asymFormContext,
  useFieldContext: useAsymFieldContext,
  useFormContext: useAsymFormContext,
} = createFormHookContexts();

function useAsymFieldMeta(description?: React.ReactNode, id?: string) {
  const field = useAsymFieldContext<unknown>();
  const reactId = React.useId();

  const controlId =
    id ??
    `${field.name.replaceAll(/[^a-zA-Z0-9_-]/g, "-")}-${reactId.replaceAll(/[:]/g, "")}`;

  const descriptionId = `${controlId}-description`;
  const errorId = `${controlId}-error`;

  const errors =
    field.state.meta.isTouched || field.form.state.submissionAttempts > 0
      ? flattenFieldErrors(field.state.meta.errors)
      : [];

  const isInvalid = errors.length > 0;

  const describedBy = [
    isEmptyNode(description) ? undefined : descriptionId,
    isInvalid ? errorId : undefined,
  ]
    .filter(Boolean)
    .join(" ");

  const fieldValue: unknown = field.state.value;

  const inputText = isPrimitiveValue(fieldValue)
    ? String(fieldValue ?? "")
    : Object.prototype.toString.call(fieldValue);

  return {
    controlId,
    describedBy: describedBy || undefined,
    descriptionId,
    errorId,
    errors,
    field,
    inputText,
    isInvalid,
  };
}

function AsymFieldShell({
  children,
  className,
  contentClassName,
  controlId,
  description,
  descriptionId,
  descriptionClassName,
  errorClassName,
  errorId,
  errors,
  disabled,
  name,
  nonNativeLabel = false,
  isInvalid,
  label,
  labelClassName,
  orientation = "vertical",
  controlBeside = false,
}: AsymFieldBaseProps & {
  children: React.ReactNode;
  /**
   * A horizontal toggle (switch): label and description stack together and
   * the control sits beside them, as shadcn's horizontal Field composes it.
   */
  controlBeside?: boolean;
  controlId: string;
  descriptionId: string;
  errorId: string;
  disabled?: boolean;
  name?: string;
  nonNativeLabel?: boolean;
  errors: AsymFieldError[];
  isInvalid: boolean;
}) {
  const field = useAsymFieldContext<unknown>();

  return (
    <FieldPrimitive.Root
      className={className}
      data-invalid={isInvalid}
      data-disabled={disabled}
      disabled={disabled}
      dirty={field.state.meta.isDirty}
      touched={field.state.meta.isTouched}
      invalid={isInvalid}
      name={name ?? field.name}
      render={<Field orientation={orientation} />}
    >
      {!isEmptyNode(label) && !controlBeside ? (
        <FieldPrimitive.Label
          className={labelClassName}
          htmlFor={controlId}
          nativeLabel={!nonNativeLabel}
          render={nonNativeLabel ? <FieldTitle /> : <FieldLabel />}
        >
          {label}
        </FieldPrimitive.Label>
      ) : null}
      <FieldContent className={contentClassName}>
        {!isEmptyNode(label) && controlBeside ? (
          <FieldPrimitive.Label
            className={labelClassName}
            htmlFor={controlId}
            nativeLabel={!nonNativeLabel}
            render={nonNativeLabel ? <FieldTitle /> : <FieldLabel />}
          >
            {label}
          </FieldPrimitive.Label>
        ) : null}
        {controlBeside ? null : children}
        {isEmptyNode(description) ? null : (
          <FieldPrimitive.Description
            id={descriptionId}
            className={descriptionClassName}
            render={<FieldDescription />}
          >
            {description}
          </FieldPrimitive.Description>
        )}
        <FieldPrimitive.Error
          id={errorId}
          match={isInvalid}
          className={errorClassName}
          render={<FieldError errors={errors} />}
        />
      </FieldContent>
      {controlBeside ? children : null}
    </FieldPrimitive.Root>
  );
}

function AsymTextField({
  autoComplete,
  className,
  contentClassName,
  description,
  descriptionClassName,
  disabled,
  errorClassName,
  id,
  inputClassName,
  inputMode,
  label,
  labelClassName,
  name,
  orientation,
  placeholder,
  type = "text",
}: AsymTextFieldProps) {
  const {
    controlId,
    describedBy,
    descriptionId,
    errorId,
    errors,
    field,
    inputText,
    isInvalid,
  } = useAsymFieldMeta(description, id);

  return (
    <AsymFieldShell
      className={className}
      contentClassName={contentClassName}
      controlId={controlId}
      description={description}
      descriptionId={descriptionId}
      errorId={errorId}
      disabled={disabled}
      name={name}
      descriptionClassName={descriptionClassName}
      errorClassName={errorClassName}
      errors={errors}
      isInvalid={isInvalid}
      label={label}
      labelClassName={labelClassName}
      orientation={orientation}
    >
      <Input
        aria-describedby={describedBy}
        aria-errormessage={isInvalid ? errorId : undefined}
        aria-invalid={isInvalid}
        autoComplete={autoComplete}
        className={inputClassName}
        disabled={disabled}
        id={controlId}
        inputMode={inputMode}
        name={name ?? field.name}
        onBlur={field.handleBlur}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
          field.handleChange(event.target.value)
        }
        placeholder={placeholder}
        type={type}
        value={inputText}
      />
    </AsymFieldShell>
  );
}

function AsymNumberField({
  allowEmpty = false,
  className,
  contentClassName,
  description,
  descriptionClassName,
  disabled,
  errorClassName,
  id,
  inputClassName,
  label,
  labelClassName,
  max,
  min,
  name,
  orientation,
  placeholder,
  step = "any",
}: AsymNumberFieldProps) {
  const {
    controlId,
    describedBy,
    descriptionId,
    errorId,
    errors,
    field,
    isInvalid,
  } = useAsymFieldMeta(description, id);

  const fieldValue = field.state.value;

  const fieldNumber = isNumeric(fieldValue) ? fieldValue : null;

  const [previousValue, setPreviousValue] = React.useState(() => fieldValue);
  const [numericValue, setNumericValue] = React.useState(fieldNumber);

  if (!Object.is(fieldValue, previousValue)) {
    setPreviousValue(() => fieldValue);
    setNumericValue(fieldNumber);
  }

  return (
    <AsymFieldShell
      className={className}
      contentClassName={contentClassName}
      controlId={controlId}
      description={description}
      descriptionId={descriptionId}
      errorId={errorId}
      disabled={disabled}
      name={name}
      descriptionClassName={descriptionClassName}
      errorClassName={errorClassName}
      errors={errors}
      isInvalid={isInvalid}
      label={label}
      labelClassName={labelClassName}
      orientation={orientation}
    >
      <NumberField
        disabled={disabled}
        name={name ?? field.name}
        min={min}
        max={max}
        step={step}
        allowOutOfRange
        format={{ useGrouping: false, maximumFractionDigits: 20 }}
        value={numericValue}
        onValueChange={(value) => {
          setNumericValue(value);

          if (value !== null) {
            field.handleChange(value);
          } else if (allowEmpty) {
            field.handleChange(undefined);
          }
        }}
        onValueCommitted={(value, details) => {
          if (
            details.reason === "input-clear" &&
            value === null &&
            !allowEmpty
          ) {
            setNumericValue(
              isNumeric(field.state.value) ? field.state.value : null,
            );
          }
        }}
      >
        <NumberFieldInput
          id={controlId}
          aria-describedby={describedBy}
          aria-errormessage={isInvalid ? errorId : undefined}
          aria-invalid={isInvalid}
          className={inputClassName}
          onBlur={field.handleBlur}
          placeholder={placeholder}
        />
      </NumberField>
    </AsymFieldShell>
  );
}

function AsymTextareaField({
  className,
  contentClassName,
  description,
  descriptionClassName,
  disabled,
  errorClassName,
  id,
  inputClassName,
  label,
  labelClassName,
  name,
  orientation,
  placeholder,
  rows,
}: AsymTextareaFieldProps) {
  const {
    controlId,
    describedBy,
    descriptionId,
    errorId,
    errors,
    field,
    inputText,
    isInvalid,
  } = useAsymFieldMeta(description, id);

  return (
    <AsymFieldShell
      className={className}
      contentClassName={contentClassName}
      controlId={controlId}
      description={description}
      descriptionId={descriptionId}
      errorId={errorId}
      disabled={disabled}
      name={name}
      descriptionClassName={descriptionClassName}
      errorClassName={errorClassName}
      errors={errors}
      isInvalid={isInvalid}
      label={label}
      labelClassName={labelClassName}
      orientation={orientation}
    >
      <FieldPrimitive.Control
        render={<Textarea rows={rows} />}
        aria-describedby={describedBy}
        aria-errormessage={isInvalid ? errorId : undefined}
        aria-invalid={isInvalid}
        className={inputClassName}
        disabled={disabled}
        id={controlId}
        name={name ?? field.name}
        onBlur={field.handleBlur}
        onValueChange={field.handleChange}
        placeholder={placeholder}
        value={inputText}
      />
    </AsymFieldShell>
  );
}

function AsymSelectField({
  className,
  contentClassName,
  description,
  descriptionClassName,
  disabled,
  errorClassName,
  id,
  label,
  labelClassName,
  name,
  options,
  orientation,
  placeholder,
  triggerClassName,
}: AsymSelectFieldProps) {
  const {
    controlId,
    describedBy,
    descriptionId,
    errorId,
    errors,
    field,
    isInvalid,
  } = useAsymFieldMeta(description, id);

  return (
    <AsymFieldShell
      className={className}
      contentClassName={contentClassName}
      controlId={controlId}
      description={description}
      descriptionId={descriptionId}
      errorId={errorId}
      disabled={disabled}
      name={name}
      descriptionClassName={descriptionClassName}
      errorClassName={errorClassName}
      errors={errors}
      isInvalid={isInvalid}
      label={label}
      labelClassName={labelClassName}
      orientation={orientation}
      nonNativeLabel
    >
      <Select
        items={options}
        disabled={disabled}
        name={name ?? field.name}
        onOpenChange={(open: boolean) => {
          if (!open) {
            field.handleBlur();
          }
        }}
        onValueChange={(value) => {
          if (value === null) {
            return;
          }

          field.handleChange(value);
        }}
        value={isText(field.state.value) ? field.state.value : null}
      >
        <SelectTrigger
          aria-describedby={describedBy}
          aria-errormessage={isInvalid ? errorId : undefined}
          aria-invalid={isInvalid}
          className={triggerClassName}
          id={controlId}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((option) => (
              <SelectItem
                disabled={option.disabled}
                key={option.value}
                value={option.value}
              >
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </AsymFieldShell>
  );
}

function AsymSwitchField({
  checkedLabel,
  className,
  contentClassName,
  description,
  descriptionClassName,
  disabled,
  errorClassName,
  id,
  label,
  labelClassName,
  name,
  orientation = "horizontal",
  switchClassName,
}: AsymSwitchFieldProps) {
  const {
    controlId,
    describedBy,
    descriptionId,
    errorId,
    errors,
    field,
    isInvalid,
  } = useAsymFieldMeta(description, id);

  const isChecked = Boolean(field.state.value);

  return (
    <AsymFieldShell
      className={cn("items-center justify-between", className)}
      contentClassName={contentClassName}
      controlBeside={orientation === "horizontal"}
      controlId={controlId}
      description={description}
      descriptionId={descriptionId}
      errorId={errorId}
      disabled={disabled}
      name={name}
      descriptionClassName={descriptionClassName}
      errorClassName={errorClassName}
      errors={errors}
      isInvalid={isInvalid}
      label={
        !isEmptyNode(checkedLabel) && isChecked ? (
          <span className="flex items-center gap-2">
            {label}
            <span className="text-muted-foreground text-xs font-normal">
              {checkedLabel}
            </span>
          </span>
        ) : (
          label
        )
      }
      labelClassName={labelClassName}
      orientation={orientation}
    >
      <Switch
        aria-describedby={describedBy}
        aria-errormessage={isInvalid ? errorId : undefined}
        aria-invalid={isInvalid}
        checked={isChecked}
        className={switchClassName}
        disabled={disabled}
        id={controlId}
        name={name ?? field.name}
        onBlur={field.handleBlur}
        onCheckedChange={(checked: boolean) => field.handleChange(checked)}
      />
    </AsymFieldShell>
  );
}

function AsymSubmitButton({
  "aria-labelledby": ariaLabelledBy,
  children,
  disabled,
  focusableWhenDisabled,
  pendingChildren,
  ...props
}: AsymSubmitButtonProps) {
  const form = useAsymFormContext();
  const labelId = React.useId();

  return (
    <form.Subscribe
      selector={(state) => ({
        canSubmit: state.canSubmit,
        isSubmitting: state.isSubmitting,
      })}
    >
      {({ canSubmit, isSubmitting }) => (
        <Button
          aria-labelledby={
            ariaLabelledBy ?? (props["aria-label"] ? undefined : labelId)
          }
          disabled={disabled || !canSubmit || isSubmitting}
          focusableWhenDisabled={focusableWhenDisabled ?? isSubmitting}
          type="submit"
          {...props}
        >
          <span id={labelId}>
            {isSubmitting ? (pendingChildren ?? children) : children}
          </span>
        </Button>
      )}
    </form.Subscribe>
  );
}

const asymFieldComponents = {
  NumberField: AsymNumberField,
  SelectField: AsymSelectField,
  SwitchField: AsymSwitchField,
  TextField: AsymTextField,
  TextareaField: AsymTextareaField,
};

const asymFormComponents = {
  SubmitButton: AsymSubmitButton,
};

const defaultAsymFormHook = createFormHook({
  fieldComponents: asymFieldComponents,
  fieldContext: asymFieldContext,
  formComponents: asymFormComponents,
  formContext: asymFormContext,
});

const useAsymForm = defaultAsymFormHook.useAppForm;

// Only components and hooks are exported so Fast Refresh can preserve state;
// the form-hook factory and the component bundles stay module-private.
export {
  AsymNumberField,
  AsymSelectField,
  AsymSubmitButton,
  AsymSwitchField,
  AsymTextField,
  AsymTextareaField,
  useAsymFieldContext,
  useAsymForm,
  useAsymFormContext,
};
