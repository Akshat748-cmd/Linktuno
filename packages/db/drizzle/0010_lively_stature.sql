ALTER TABLE "order_messages" ADD COLUMN "provider_message_id" text;--> statement-breakpoint
ALTER TABLE "order_messages" ADD COLUMN "hash_kid" integer;--> statement-breakpoint
CREATE INDEX "order_messages_provider_msg_idx" ON "order_messages" USING btree ("provider_message_id");