import { Smartphone, Network, UsersRound, Mail } from 'lucide-react'

export function whatsAppPages(ar: boolean) {
  return [
    {
      destination: 'whatsapp',
      Icon: Smartphone,
      label: ar ? 'ربط الهاتف' : 'Phone connection',
      description: ar ? 'ربط واتساب أو تغيير الهاتف' : 'Link WhatsApp or change phones',
    },
    {
      destination: 'whatsapp-groups',
      Icon: Network,
      label: ar ? 'مجموعات المجتمع' : 'Community groups',
      description: ar ? 'ربط مجموعات واتساب بالحلقات' : 'Match WhatsApp groups to halaqas',
    },
    {
      destination: 'whatsapp-diff',
      Icon: UsersRound,
      label: ar ? 'مقارنة العضوية' : 'Compare membership',
      description: ar
        ? 'الفروق بين طلاب الدورة وأعضاء واتساب'
        : 'See who is missing from WhatsApp or the roster',
    },
    {
      destination: 'whatsapp-invites',
      Icon: Mail,
      label: ar ? 'دعوات المجموعات' : 'Group invitations',
      description: ar ? 'نسخ دعوات واتساب للطلاب' : 'Copy WhatsApp invitations for students',
    },
  ] as const
}
