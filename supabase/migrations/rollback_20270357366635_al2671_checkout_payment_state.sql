BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.checkout_payment_state(text,text,uuid,uuid,boolean,uuid,uuid,uuid,text);
COMMIT;
