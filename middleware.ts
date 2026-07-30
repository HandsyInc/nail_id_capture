import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server'

// Founder-only surfaces. /clients was previously absent here and was
// protected only by getOrCreateArtist() throwing, which returned a 500
// instead of sending an unauthenticated visitor to sign-in. No data ever
// leaked, but the boundary belongs in middleware rather than relying on an
// exception escaping a data helper.
//
// The public, token-gated artist surfaces (/capture, /fit, /try-these, /r)
// are deliberately NOT listed — an artist must never need a founder login
// to read their own result.
const isProtectedRoute = createRouteMatcher([
  '/dashboard(.*)',
  '/measure(.*)',
  '/clients(.*)',
])

export default clerkMiddleware(async (auth, req) => {
  if (isProtectedRoute(req)) await auth.protect()
})

export const config = {
  matcher: [
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    '/(api|trpc)(.*)',
  ],
}