# Deployment preparation

This build is not production-ready. The current frontend can be built with `npm run build`; the output is in `dist/`.

Before deployment:

1. Create a staging Supabase project and configure environment values outside source control.
2. Apply and review the migrations, then test RLS against owner, other student, assigned/unassigned mentor and administrator accounts.
3. Configure email confirmation, password reset redirects, password policy, rate limits and allowed origins.
4. Complete school approval, child/student privacy review, retention decisions and incident response.
5. Add the trusted mentor provisioning workflow and the remaining student/mentor features.
6. Add server-side AI/search integrations if approved; protect credentials and apply rate limits.
7. Run build, unit tests, accessibility checks, responsive checks and service integration tests.

Do not deploy with real student records until the above reviews are complete.
