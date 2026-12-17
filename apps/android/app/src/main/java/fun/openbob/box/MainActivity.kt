package `fun`.openbob.box

import android.util.Log
import `fun`.openbob.box.control.ControlService

/** The Bob box as HOME: Bob OS on the screen ([BobHostActivity]), handing any non-HOME launch to HOME. */
class MainActivity : BobHostActivity() {
    override fun opens(): Boolean {
        // Bob is HOME: this non-HOME launch would be a second task of Bob's. Hand it to HOME.
        if (HomeAliasReceiver.forwardToHome(this, intent)) {
            Log.i("BobBox", "forwarded to home")
            startActivity(HomeAliasReceiver.homeIntent(this))
            return false
        }
        // Bob's control channel runs beside him in its own process; this screen starts unblanked (and is offered a
        // verified update that is still waiting).
        ControlService.start(this, blank = false, action = ControlService.ACTION_OPENED)
        return true
    }
}
