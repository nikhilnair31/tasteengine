package com.niknair.tasteengine.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.niknair.tasteengine.LocalTaste
import com.niknair.tasteengine.AppFont
import com.niknair.tasteengine.Session
import com.niknair.tasteengine.net.Api
import com.niknair.tasteengine.net.ApiException
import kotlinx.coroutines.launch

@Composable
fun SettingsScreen(
    onThemeChange: (Boolean) -> Unit,
    onLogout: () -> Unit,
    openTrash: () -> Unit = {},
    openCleanup: () -> Unit = {},
    onBack: () -> Unit = {},
) {
    val t = LocalTaste.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val version = remember {
        runCatching {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName
        }.getOrNull() ?: ""
    }
    var server by remember { mutableStateOf(Session.serverUrl) }
    var user by remember { mutableStateOf(Session.user) }
    var pass by remember { mutableStateOf(Session.pass) }
    var dark by remember { mutableStateOf(Session.darkTheme) }
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf<String?>(null) }

    Column(
        Modifier
            .fillMaxSize()
            .background(t.canvas)
            .statusBarsPadding()
            .verticalScroll(rememberScrollState()),
    ) {
        PageHeader("settings", onBack, field = false)
        Column(
            Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 34.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            // ------------------------------------------------ connection
            Column {
                SectionLabel("connection")
                Spacer(Modifier.height(8.dp))
                // one field cluster, not three floating rows
                Column(
                    Modifier
                        .fillMaxWidth()
                        .background(t.surface)
                        .border(1.dp, t.lineSoft, RoundedCornerShape(0.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    TasteField(
                        value = server,
                        onValueChange = { server = it },
                        placeholder = "server url",
                        modifier = Modifier.fillMaxWidth(),
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
                            keyboardType = KeyboardType.Uri,
                        ),
                    )
                    TasteField(
                        value = user,
                        onValueChange = { user = it },
                        placeholder = "username",
                        modifier = Modifier.fillMaxWidth(),
                    )
                    TasteField(
                        value = pass,
                        onValueChange = { pass = it },
                        placeholder = "password",
                        modifier = Modifier.fillMaxWidth(),
                        password = true,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FlatButton("save", onClick = {
                            Session.save(server, user, pass)
                            status = "saved"
                        })
                        FlatButton(
                            text = if (busy) "testing…" else "test",
                            ghost = true,
                            enabled = !busy,
                            onClick = {
                                if (!busy) {
                                    busy = true
                                    status = "testing…"
                                    Session.save(server, user, pass)
                                    scope.launch {
                                        status = try {
                                            Api.meta()
                                            "connected ✓"
                                        } catch (e: ApiException) {
                                            if (e.code == 401) "wrong login" else "error: ${e.message}"
                                        } catch (e: Exception) {
                                            "error: ${e.message ?: "no route"}"
                                        }
                                        busy = false
                                    }
                                }
                            },
                        )
                    }
                }
                if (status != null) {
                    Spacer(Modifier.height(6.dp))
                    Text(status ?: "", color = t.muted, fontSize = 12.sp, fontFamily = AppFont)
                }
            }

            // --------------------------------------------------- library
            Column {
                SectionLabel("library")
                Spacer(Modifier.height(8.dp))
                SettingRow(
                    title = "trash",
                    subtitle = "restore or destroy deleted saves",
                    onClick = openTrash,
                )
                Spacer(Modifier.height(6.dp))
                SettingRow(
                    title = "cleanup",
                    subtitle = "review duplicates and empty links",
                    onClick = openCleanup,
                )
            }

            // ------------------------------------------------ appearance
            Column {
                SectionLabel("appearance")
                Spacer(Modifier.height(8.dp))
                Row(
                    Modifier
                        .fillMaxWidth()
                        .background(t.surface)
                        .border(1.dp, t.lineSoft, RoundedCornerShape(0.dp))
                        .padding(horizontal = 12.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("dark theme", color = t.text, fontSize = 14.sp, fontFamily = AppFont, fontWeight = FontWeight.Medium)
                    Spacer(Modifier.weight(1f))
                    SquareSwitch(
                        checked = dark,
                        onCheckedChange = {
                            dark = it
                            onThemeChange(it)
                        },
                    )
                }
            }

            // --------------------------------------------------- account
            Column {
                SectionLabel("account")
                Spacer(Modifier.height(8.dp))
                FlatButton("logout", danger = true, modifier = Modifier.fillMaxWidth(), onClick = {
                    Session.clear()
                    onLogout()
                })
            }

            Text(
                "taste engine android · v$version",
                color = t.muted,
                fontSize = 11.sp,
                fontFamily = AppFont,
                modifier = Modifier.padding(top = 4.dp),
            )
        }
    }
}

/** One tappable settings row: title, quiet subtitle, hairline card. */
@Composable
private fun SettingRow(title: String, subtitle: String, onClick: () -> Unit) {
    val t = LocalTaste.current
    Row(
        Modifier
            .fillMaxWidth()
            .background(t.surface)
            .border(1.dp, t.lineSoft, RoundedCornerShape(0.dp))
            .clickable { onClick() }
            .padding(horizontal = 12.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, color = t.text, fontSize = 14.sp, fontFamily = AppFont, fontWeight = FontWeight.Medium)
            Spacer(Modifier.height(2.dp))
            Text(subtitle, color = t.muted, fontSize = 11.sp, fontFamily = AppFont)
        }
        Text("›", color = t.muted, fontSize = 18.sp, fontFamily = AppFont)
    }
}
