package bg.qrorders.device

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Автостарт след включване на таблета (реш. 11): Android до 9, „device owner“ и TV кутии с разрешение
 * „показване върху други приложения“. На Android 10+ таблет приложението тръгва като начален екран (MainActivity).
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}
