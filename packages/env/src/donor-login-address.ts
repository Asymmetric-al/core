const GENERATED_ADDRESS = /@donor-login\.invalid\.?[\s>]*$/i;

export const isDonorLoginAddress = (address: string): boolean =>
  GENERATED_ADDRESS.test(address.normalize("NFKC"));
