let lastLabel: unknown;

export const savedLabel = {
  toJSON: () => lastLabel,
};

export function useSaveSupportLabel() {
  return {
    isPending: false,
    mutateAsync: async (value: unknown) => {
      lastLabel = value;

      return value;
    },
  };
}
