## AL-2671 Checkout payment state

| Function                                                                    | Security | EXECUTE grantees (exact)           |
| --------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `public.checkout_payment_state(text,text,uuid,uuid,boolean,uuid,uuid,uuid)` | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270357366655_al2671_checkout_payment_state.sql` lets the checkout server read collection for one attempt on the admitted Site or donor account. The answer contains only the payment state.
