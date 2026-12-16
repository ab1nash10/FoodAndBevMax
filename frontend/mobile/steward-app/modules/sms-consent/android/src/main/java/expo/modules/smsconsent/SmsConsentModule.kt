package expo.modules.smsconsent

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import androidx.core.os.BundleCompat
import com.google.android.gms.auth.api.phone.SmsRetriever
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Status
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val CONSENT_REQUEST = 24601
private const val PLAY_SERVICES = "com.google.android.gms"

/**
 * Android's SMS User Consent: the next text message with a code that arrives within five minutes is
 * shown to the steward, who taps Allow to hand it to the app. No SMS permission, and no change to the
 * OTP text (its wording is a fixed DLT template, so the hash a fully automatic read needs can't be added).
 */
class SmsConsentModule : Module() {
  private var waiting: Promise? = null
  private var receiver: BroadcastReceiver? = null

  override fun definition() = ModuleDefinition {
    Name("SmsConsent")

    // The message, once allowed; null when declined, when none comes in 5 minutes, or when stopped.
    AsyncFunction("nextMessage") { promise: Promise ->
      finish(null)
      val context = appContext.reactContext ?: return@AsyncFunction promise.resolve(null)
      waiting = promise
      val listener = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
          val extras = intent.extras ?: return
          val status = BundleCompat.getParcelable(extras, SmsRetriever.EXTRA_STATUS, Status::class.java)
          if (status?.statusCode != CommonStatusCodes.SUCCESS) return finish(null)
          val consent = BundleCompat.getParcelable(extras, SmsRetriever.EXTRA_CONSENT_INTENT, Intent::class.java)
          val activity = appContext.currentActivity
          // Only Play services' own consent screen, and one that is given no access to files.
          val grants = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
          if (
            consent == null || activity == null ||
            consent.resolveActivity(activity.packageManager)?.packageName != PLAY_SERVICES ||
            consent.flags and grants != 0
          ) return finish(null)
          activity.startActivityForResult(consent, CONSENT_REQUEST)
        }
      }
      ContextCompat.registerReceiver(
        context, listener, IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION),
        SmsRetriever.SEND_PERMISSION, null, ContextCompat.RECEIVER_EXPORTED,
      )
      receiver = listener
      SmsRetriever.getClient(context).startSmsUserConsent(null).addOnFailureListener { finish(null) }
    }

    // Off the sign-in screen (signed in, or the number changed): no prompt later.
    AsyncFunction("stop") { finish(null) }

    OnActivityResult { _, payload ->
      if (payload.requestCode != CONSENT_REQUEST) return@OnActivityResult
      val allowed = payload.resultCode == Activity.RESULT_OK
      finish(if (allowed) payload.data?.getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE) else null)
    }

    OnDestroy { finish(null) }
  }

  @Synchronized
  private fun finish(message: String?) {
    receiver?.let { listener -> runCatching { appContext.reactContext?.unregisterReceiver(listener) } }
    receiver = null
    waiting?.resolve(message)
    waiting = null
  }
}
