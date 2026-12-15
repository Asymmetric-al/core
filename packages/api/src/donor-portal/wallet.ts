export type DonorWalletState = {
  status: "not_linked";
  methods: [];
};

export function listDonorWallet(): DonorWalletState {
  return { status: "not_linked", methods: [] };
}
