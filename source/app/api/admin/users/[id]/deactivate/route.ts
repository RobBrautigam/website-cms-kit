import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { requireSuperAdmin } from '@/lib/auth/require'
import { isLastActiveSuperAdmin, superAdminRemains } from '@/lib/auth/team-queries'
import { recordAdminAction } from '@/lib/auth/audit'
import { crossSiteRefusal } from '@/lib/security/request-origin'

// 100 years in hours - Supabase's ban_duration accepts a Go-style duration
// string. Effectively permanent for any human admin lifetime, and trivially
// reversible via /reactivate.
const BAN_DURATION = '876000h'

/**
 * POST /api/admin/users/[id]/deactivate
 *
 * Super-admin only. Soft-deactivates the target user:
 *   - Bans the auth.users row (revokes any active session immediately)
 *   - Sets user_roles.deactivated_at = now()
 *
 * Refuses to deactivate the only active super_admin.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const refused = crossSiteRefusal(request)
  if (refused) return refused
  await requireSuperAdmin()

  const { id: targetUserId } = await params

  let isLast: boolean
  try {
    isLast = await isLastActiveSuperAdmin(targetUserId)
  } catch {
    return NextResponse.json(
      { error: 'Could not check the other super-admins, so nothing was changed. Try again.' },
      { status: 500 },
    )
  }
  if (isLast) {
    return NextResponse.json(
      {
        error:
          'Cannot deactivate the only active super-admin. Promote someone else first.',
      },
      { status: 400 },
    )
  }

  const svc = createServiceClient()

  // Snapshot the email before mutating so the audit payload is complete even
  // if the user record is later renamed.
  const { data: targetUser } = await svc.auth.admin.getUserById(targetUserId)
  const targetEmail = targetUser?.user?.email ?? null

  const { error: banError } = await svc.auth.admin.updateUserById(targetUserId, {
    ban_duration: BAN_DURATION,
  })
  if (banError) {
    return NextResponse.json({ error: banError.message }, { status: 500 })
  }

  // Answers with the role of the account this call switched off, or nothing when it was off already.
  const deactivatedAt = new Date().toISOString()
  const { data: marked, error: markError } = await svc
    .from('user_roles')
    .update({ deactivated_at: deactivatedAt })
    .eq('user_id', targetUserId)
    .is('deactivated_at', null)
    .select('role')

  if (markError) {
    // Best-effort rollback: lift the ban so we don't leave a half-state.
    try {
      await svc.auth.admin.updateUserById(targetUserId, { ban_duration: 'none' })
    } catch { /* ignore */ }
    return NextResponse.json({ error: markError.message }, { status: 500 })
  }

  let undoFailure: string | null = null
  if (marked?.[0]?.role === 'super_admin' && !(await superAdminRemains())) {
    // The ban first, as /reactivate does: an account never reads as active while it cannot sign in.
    const { error: unbanError } = await svc.auth.admin.updateUserById(targetUserId, { ban_duration: 'none' })
    const { error: undoError } = unbanError
      ? { error: unbanError }
      : await svc
          .from('user_roles')
          .update({ deactivated_at: null })
          .eq('user_id', targetUserId)
          .eq('deactivated_at', deactivatedAt)
    if (!undoError) {
      return NextResponse.json(
        { error: 'Could not confirm another active super-admin, so the account was put back. Try again.' },
        { status: 500 },
      )
    }
    undoFailure = undoError.message
  }

  await recordAdminAction({
    action: 'user.deactivate',
    resource_type: 'user',
    resource_id: targetUserId,
    payload: { email: targetEmail },
  })

  if (undoFailure) {
    return NextResponse.json({ error: `The account could not be put back: ${undoFailure}` }, { status: 500 })
  }
  return NextResponse.json({ success: true })
}
