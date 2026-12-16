CREATE TABLE "publisher_payout_details" (
	"domain" text PRIMARY KEY NOT NULL,
	"method" text NOT NULL,
	"details_enc" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
