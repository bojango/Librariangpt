#include "postgres.h"
#include "fmgr.h"
#include "utils/guc.h"

PG_MODULE_MAGIC;

static char *jwt_subject;
static char *jwt_claims;

/* Test fixture only. Model the hosted SET restriction on an isolated server. */
PGDLLEXPORT void
_PG_init(void)
{
    DefineCustomStringVariable("request.jwt.claim.sub", "Fixture JWT subject.",
                               NULL, &jwt_subject, "", PGC_SUSET, 0, NULL, NULL, NULL);
    DefineCustomStringVariable("request.jwt.claims", "Fixture JWT claims.",
                               NULL, &jwt_claims, "", PGC_SUSET, 0, NULL, NULL, NULL);
}
