AUDIT of current product:
## What could be smoother (UX)

1.  No capture confirmation.  No sound, haptic, or flash when a frame is taken: on Upper/Lower scans the screen is out of sight and the patient cannot tell whether it fired.
2.  No retake? A blurry frame or a unsatisfied image for the user forces a full 5-angle restart.
3.  Upper scan loses the front incisors  and silently restarts the countdown on face re-alignment, with no reason shown.
4.  "Find Your Dentist" is blocking and has no scheduling step  — it connects live instead of collecting availability, and the user cannot navigate away while matching runs. It should be async with a push notification on match.
5.  State-level matching is too coarse;  ZIP or geo-radius would be materially better.
6.  Follow-up email arrived ~8-10 min later  and still did not request availability of patient.

## Clinical-accuracy concerns/questions

7.  Ambient lighting is not validated  — warm indoor light biases discoloration scoring. Needs a brightness/white-balance pre-check and a "daylight or neutral white" instruction.
8.  Prosthetics confound the model.  My aged crown + one cavity returned 100% discoloration and 100% ulcer. Restorations are not distinguished from natural dentition — a real false-positive and trust risk.

## Mobile camera-stability challenges

-  Hand tremor at close focal distance  →  burst capture + sharpest-frame pick
-  Front vs. rear camera tradeoff  — front gives framing feedback but is lower resolution; rear is sharper but blind, so assisted picture (clicked by someone else) clicking option with back camera should be useful.

## Other
- In my case specifically as I have one cap in a incisor and a cavity in my tooth unable to differentiate fake tooth with the regular.(In my case the cap is yellowed over the years compared to other teeths, is it falsly boosting the discoloration detection score?? as it was 100%)